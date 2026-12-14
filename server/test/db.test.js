/**
 * Unit tests for src/db.js (accounts, chats, messages, receipts) on a temporary
 * database file. These check the storage rules directly, without starting the server.
 *
 * Run: npm test
 */

const { after, before, test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-db-'));
const databaseFile = path.join(temp, 'unit.db');
const db = require('../src/db').openDatabase(databaseFile);
after(() => {
  db.close();
  fs.rmSync(temp, { recursive: true, force: true });
});

let alice, bob, carol, dave;
before(async () => {
  const users = await Promise.all(['alice', 'bob', 'carol', 'dave'].map((username) => db.register({ username, password: 'secret1' })));
  [alice, bob, carol, dave] = users.map(({ user }) => user);
});

/** A message payload as the phone sends it. */
const payload = (conversationId, text = 'hi', messageId = crypto.randomUUID()) =>
  ({ messageId, conversationId, text, encrypted: false, nonce: null, sentAt: Date.now() });

/** Asserts that fn throws a ClientError with this HTTP status. */
const throwsStatus = (fn, status) =>
  assert.throws(fn, (err) => err instanceof db.ClientError && err.status === status);
const rejectsStatus = (fn, status) =>
  assert.rejects(fn, (err) => err instanceof db.ClientError && err.status === status);

// ---------- accounts ----------

test('passwords are stored as salted hashes, never as text', async () => {
  const { user, token } = await db.register({ username: 'hashcheck', password: 'secret1' });
  await db.register({ username: 'hashtwin', password: 'secret1' }); // same password, different user
  assert.equal(db.userFromToken(token).id, user.id);
  assert.ok(!('password_hash' in user) && !('salt' in user), 'user object must not leak the hash');

  // Look at the raw rows in the database file.
  const { DatabaseSync } = require('node:sqlite');
  const raw = new DatabaseSync(databaseFile, { readOnly: true });
  const [a, b] = raw.prepare("SELECT password_hash, salt FROM users WHERE username IN ('hashcheck', 'hashtwin')").all();
  raw.close();
  assert.ok(!a.password_hash.includes('secret1'), 'plain password must not be stored');
  assert.notEqual(a.salt, b.salt, 'each user gets their own random salt');
  assert.notEqual(a.password_hash, b.password_hash, 'same password, different salt -> different hash');
});

test('usernames are unique and case-insensitive; bad input is refused', async () => {
  await rejectsStatus(() => db.register({ username: 'ALICE', password: 'secret1' }), 409);
  await rejectsStatus(() => db.register({ username: 'a', password: 'secret1' }), 400);
  await rejectsStatus(() => db.register({ username: 'has space', password: 'secret1' }), 400);
  await rejectsStatus(() => db.register({ username: 'shortpw', password: '12345' }), 400);
});

test('login checks the password; logout ends only that session', async () => {
  await rejectsStatus(() => db.login({ username: 'alice', password: 'wrong!!' }), 401);
  await rejectsStatus(() => db.login({ username: 'nobody', password: 'secret1' }), 401);
  const first = await db.login({ username: 'Alice', password: 'secret1' });
  const second = await db.login({ username: 'alice', password: 'secret1' });
  db.logout(first.token);
  assert.equal(db.userFromToken(first.token), null);
  assert.equal(db.userFromToken(second.token).id, alice.id);
  assert.equal(db.userFromToken(undefined), null);
});

// ---------- conversations ----------

test('two people only ever have one private chat', () => {
  const a = db.getOrCreatePrivate(alice.id, bob.id);
  const b = db.getOrCreatePrivate(bob.id, alice.id);
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(a.conversation.id, b.conversation.id);
  throwsStatus(() => db.getOrCreatePrivate(alice.id, alice.id), 400);
  throwsStatus(() => db.getOrCreatePrivate(alice.id, 'u_missing'), 404);
});

test('a group needs a name and at least 2 other real users', () => {
  throwsStatus(() => db.createGroup(alice.id, '  ', [bob.id, carol.id]), 400);
  throwsStatus(() => db.createGroup(alice.id, 'Pair', [bob.id]), 400);
  throwsStatus(() => db.createGroup(alice.id, 'Ghosts', ['u_x', 'u_y']), 400);
  const group = db.createGroup(alice.id, 'Team', [bob.id, carol.id, bob.id]);
  assert.equal(group.type, 'group');
  assert.deepEqual([...group.members].sort(), [alice.id, bob.id, carol.id].sort());
});

// ---------- messages: no duplication, no loss, order ----------

test('a resent messageId is stored once and acked with the same serverTime', () => {
  const chat = db.getOrCreatePrivate(alice.id, bob.id).conversation;
  const p = payload(chat.id, 'only once');
  const first = db.storeMessage(alice, p);
  const resend = db.storeMessage(alice, p);
  assert.equal(first.duplicate, false);
  assert.equal(resend.duplicate, true);
  assert.equal(resend.message.serverTime, first.message.serverTime);
  assert.equal(db.messagesOf(chat.id).filter((m) => m.messageId === p.messageId).length, 1);
});

test('someone else reusing a messageId gets 409; outsiders get 403', () => {
  const chat = db.getOrCreatePrivate(alice.id, bob.id).conversation;
  const p = payload(chat.id);
  db.storeMessage(alice, p);
  throwsStatus(() => db.storeMessage(bob, p), 409);
  throwsStatus(() => db.storeMessage(carol, payload(chat.id)), 403);
  throwsStatus(() => db.storeMessage(alice, payload(chat.id, '')), 413);
});

test('serverTime strictly increases, even within the same millisecond', () => {
  const chat = db.getOrCreatePrivate(alice.id, dave.id).conversation;
  const times = Array.from({ length: 20 }, () => db.storeMessage(alice, payload(chat.id)).message.serverTime);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] > times[i - 1], `time ${i} not increasing`);
});

test('missedSince returns exactly what was sent while offline, only from my chats', () => {
  const group = db.createGroup(alice.id, 'Offline test', [bob.id, carol.id]);
  const aliceDave = db.getOrCreatePrivate(alice.id, dave.id).conversation;
  const latest = (msgs) => msgs.reduce((max, m) => Math.max(max, m.serverTime), 0);

  const bobLastSeen = latest(db.missedSince(bob.id, 0)); // Bob goes offline here
  db.storeMessage(alice, payload(group.id, 'one'));
  db.storeMessage(alice, payload(aliceDave.id, 'not for bob'));
  db.storeMessage(carol, payload(group.id, 'two'));

  const missed = db.missedSince(bob.id, bobLastSeen); // Bob reconnects
  assert.deepEqual(missed.map((m) => m.text), ['one', 'two']);
  assert.equal(db.missedSince(bob.id, latest(missed)).length, 0, 'nothing twice');
});

// ---------- receipts (ticks) ----------

test('receipts: read implies delivered, the sender is ignored, and ticks show up in missedSince', () => {
  const chat = db.getOrCreatePrivate(carol.id, dave.id).conversation;
  const { message } = db.storeMessage(carol, payload(chat.id, 'did you see this?'));
  const before = message.serverTime;

  assert.deepEqual(db.storeReceipt(carol.id, chat.id, [message.messageId], 'read').confirmed, [], 'sender cannot tick own message');
  assert.deepEqual(db.storeReceipt(dave.id, chat.id, [message.messageId], 'read').changed, [message.messageId]);
  const retry = db.storeReceipt(dave.id, chat.id, [message.messageId], 'read');
  assert.deepEqual(retry.changed, [], 'no change the second time');
  assert.deepEqual(retry.confirmed, [message.messageId], 'a lost acknowledgement can be recovered');

  const [updated] = db.missedSince(carol.id, before); // Carol reconnects: her tick changed
  assert.equal(updated.messageId, message.messageId);
  assert.deepEqual(updated.deliveredTo, [dave.id]);
  assert.deepEqual(updated.readBy, [dave.id]);
  throwsStatus(() => db.storeReceipt(alice.id, chat.id, [message.messageId], 'read'), 403);
  throwsStatus(() => db.storeReceipt(dave.id, chat.id, [message.messageId], 'seen'), 400);
});

// ---------- pins and stats ----------

test('each user pins at most 3 chats, independently of others', () => {
  const chats = [bob, carol, dave].map((u) => db.getOrCreatePrivate(alice.id, u.id).conversation);
  chats.forEach((c) => db.setPinned(alice.id, c.id, true));
  const extra = db.createGroup(alice.id, 'Fourth', [bob.id, carol.id]);
  throwsStatus(() => db.setPinned(alice.id, extra.id, true), 409);
  assert.notEqual(db.setPinned(bob.id, chats[0].id, true), null, "Alice's pins don't count for Bob");
  db.setPinned(alice.id, chats[0].id, false);
  assert.notEqual(db.setPinned(alice.id, extra.id, true), null);
});

test('storageStats counts what is in the database', () => {
  const stats = db.storageStats();
  assert.ok(stats.users >= 4);
  assert.ok(stats.groups >= 1 && stats.privateChats >= 1);
  assert.ok(stats.storedMessages >= 20);
  assert.ok(stats.activeSessions >= 1);
});

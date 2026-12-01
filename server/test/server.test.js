/**
 * End-to-end test: starts the real server (on a temporary database),
 * talks to it with both protocols, restarts it, and checks nothing was lost.
 *
 * Run: npm test
 */

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const WebSocket = require('ws');

const PORT = 3990 + Math.floor(Math.random() * 9);
const BASE = `http://localhost:${PORT}`;
const DB_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chat-test-')), 'test.db');

function startServer() {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT, DB_FILE, QUIET: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return new Promise((resolve) => child.stdout.on('data', (d) => d.toString().includes('running') && resolve(child)));
}
const stopServer = (child) => new Promise((resolve) => { child.on('exit', resolve); child.kill(); });

async function call(method, url, token, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

function openWs(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${PORT}/ws?token=${token}`);
    ws.frames = [];
    ws.on('message', (d) => ws.frames.push(JSON.parse(d)));
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = (id, conversationId, text = 'hello') => ({ messageId: id, conversationId, text, encrypted: false, nonce: null, sentAt: Date.now() });

test('register, chat over both protocols, receipts, presence, persistence', async () => {
  let server = await startServer();
  try {
    // --- registration + login ---
    const a = await call('POST', '/api/register', null, { username: 'alice', password: 'pw1234', displayName: 'Alice' });
    const b = await call('POST', '/api/register', null, { username: 'bob', password: 'pw1234', displayName: 'Bob' });
    assert.equal(a.status, 201);
    assert.equal((await call('POST', '/api/register', null, { username: 'alice', password: 'xxxx' })).status, 409);
    assert.equal((await call('POST', '/api/login', null, { username: 'alice', password: 'wrong' })).status, 401);
    const login = await call('POST', '/api/login', null, { username: 'ALICE', password: 'pw1234' });
    assert.equal(login.status, 200);
    assert.ok(!('password_hash' in login.body.user) && !('salt' in login.body.user));
    const A = a.body.token, B = b.body.token, aliceId = a.body.user.id, bobId = b.body.user.id;

    // --- private chat (created once) ---
    const conv = (await call('POST', '/api/conversations/private', A, { userId: bobId })).body;
    assert.equal((await call('POST', '/api/conversations/private', B, { userId: aliceId })).body.id, conv.id);

    // --- WebSocket: send → ack → push; duplicate not stored twice ---
    const wsA = await openWs(A);
    const wsB = await openWs(B);
    await wait(100);
    assert.ok(wsA.frames.some((f) => f.type === 'presence' && f.userId === bobId && f.online));

    wsA.send(JSON.stringify({ type: 'message', payload: msg('m1', conv.id) }));
    wsA.send(JSON.stringify({ type: 'message', payload: msg('m1', conv.id) })); // resend
    await wait(150);
    const acks = wsA.frames.filter((f) => f.type === 'ack' && f.messageId === 'm1');
    assert.equal(acks.length, 2);
    assert.equal(acks[0].serverTime, acks[1].serverTime);
    assert.equal(wsB.frames.filter((f) => f.type === 'message').length, 1);

    // --- SSE half: POST /api/send returns the ack; non-member is refused ---
    const sent = await call('POST', '/api/send', B, { type: 'message', payload: msg('m2', conv.id, 'hi back') });
    assert.equal(sent.body.type, 'ack');
    assert.ok(sent.body.serverTime > acks[0].serverTime);
    const carol = await call('POST', '/api/register', null, { username: 'carol', password: 'pw1234' });
    assert.equal((await call('POST', '/api/send', carol.body.token, { type: 'message', payload: msg('m3', conv.id) })).status, 403);
    await wait(100);
    assert.ok(wsA.frames.some((f) => f.type === 'message' && f.payload.messageId === 'm2'));

    // --- receipts: Bob reads m1 → Alice gets it; can't "read" own message ---
    wsB.send(JSON.stringify({ type: 'receipt', status: 'read', conversationId: conv.id, messageIds: ['m1', 'm2'] }));
    await wait(100);
    const receipt = wsA.frames.find((f) => f.type === 'receipt');
    assert.deepEqual(receipt.messageIds, ['m1']);
    assert.equal(receipt.userId, bobId);

    // --- presence: Bob leaves → last seen ---
    wsB.close();
    await wait(150);
    const off = wsA.frames.find((f) => f.type === 'presence' && f.userId === bobId && !f.online);
    assert.ok(off && off.lastSeen > 0);
    wsA.close();
  } finally {
    await stopServer(server);
  }

  // --- restart: everything is still there (database on disk) ---
  server = await startServer();
  try {
    const login = await call('POST', '/api/login', null, { username: 'bob', password: 'pw1234' });
    const convs = (await call('GET', '/api/conversations', login.body.token)).body;
    assert.equal(convs.length, 1);
    const history = (await call('GET', `/api/conversations/${convs[0].id}/messages`, login.body.token)).body;
    assert.deepEqual(history.map((m) => m.messageId), ['m1', 'm2']);
    assert.deepEqual(history[0].readBy, [login.body.user.id]);
    const missed = (await call('GET', `/api/messages/missed?since=${history[0].serverTime}`, login.body.token)).body;
    assert.ok(missed.some((m) => m.messageId === 'm2'));
    const users = (await call('GET', '/api/users', login.body.token)).body;
    assert.ok(users.find((u) => u.username === 'bob').lastSeen > 0);
  } finally {
    await stopServer(server);
  }
});

test('pinned chats: per user, max 3, pushed to my other devices, saved', async () => {
  const server = await startServer();
  try {
    const reg = (u) => call('POST', '/api/register', null, { username: u, password: 'pw1234', displayName: u });
    const me = await reg('pinme');
    const others = await Promise.all(['pal1', 'pal2', 'pal3', 'pal4'].map(reg));
    const T = me.body.token;
    const convs = [];
    for (const o of others) convs.push((await call('POST', '/api/conversations/private', T, { userId: o.body.user.id })).body);

    const myOtherPhone = await openWs(T);
    const pin = (id, pinned, token = T) => call('PUT', `/api/conversations/${id}/pin`, token, { pinned });
    for (const c of convs.slice(0, 3)) assert.equal((await pin(c.id, true)).status, 200);
    assert.equal((await pin(convs[3].id, true)).status, 409); // 4th refused
    assert.equal((await pin(convs[0].id, true)).status, 200); // pinning again is fine
    assert.equal((await pin('nope', true)).status, 403);

    await wait(100);
    assert.equal(myOtherPhone.frames.filter((f) => f.type === 'pin' && f.pinnedAt).length, 4);

    // per user: the other person does NOT see it pinned
    const theirs = (await call('GET', '/api/conversations', others[0].body.token)).body;
    assert.equal(theirs[0].pinnedAt, null);

    // unpin → frees a slot
    assert.equal((await pin(convs[1].id, false)).body.pinnedAt, null);
    assert.equal((await pin(convs[3].id, true)).status, 200);
    const mine = (await call('GET', '/api/conversations', T)).body;
    assert.deepEqual(mine.filter((c) => c.pinnedAt).map((c) => c.id).sort(), [convs[0].id, convs[2].id, convs[3].id].sort());
    myOtherPhone.close();
  } finally {
    await stopServer(server);
  }
});

'use strict';

const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const WebSocket = require('ws');
const nacl = require('../../client/vendor/nacl-fast.min.js');

const temp = mkdtempSync(join(tmpdir(), 'messaging-live-'));
Object.assign(process.env, {
  HOST: '127.0.0.1', PORT: '0', HTTPS_PORT: 'off', DB_FILE: join(temp, 'test.db'), TLS_CERT: '', TLS_KEY: '',
});

let server;
let origin;

before(async () => {
  server = await require('../src/server').start();
  origin = 'http://127.0.0.1:' + server.address.port;
});

after(async () => {
  await server?.stop();
  rmSync(temp, { recursive: true, force: true });
});

function request(path, headers = {}, body, method = body === undefined ? 'GET' : 'POST') {
  return fetch(origin + path, {
    method,
    headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
}

const bearer = (token) => ({ Authorization: 'Bearer ' + token });
const credentials = (username) => ({ username, password: 'password1' });

async function register(username) {
  const result = await request('/api/register', {}, credentials(username));
  assert.equal(result.status, 201);
  return result.json();
}

function openSocket(context, headers, path = '/ws') {
  const socket = new WebSocket(origin.replace(/^http/, 'ws') + path, { headers });
  context.after(() => socket.terminate());
  return socket;
}

function waitForFrame(socket, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', onMessage);
      reject(new Error('Timed out waiting for matching WebSocket frame'));
    }, 3000);
    function onMessage(raw) {
      const frame = JSON.parse(raw);
      if (!predicate(frame)) return;
      clearTimeout(timer);
      socket.off('message', onMessage);
      resolve(frame);
    }
    socket.on('message', onMessage);
  });
}

function readEvents(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  return {
    close: () => reader.cancel(),
    async next(predicate) {
      while (true) {
        const end = pending.indexOf('\n\n');
        if (end >= 0) {
          const event = pending.slice(0, end);
          pending = pending.slice(end + 2);
          if (!event.startsWith('data: ')) continue;
          const frame = JSON.parse(event.slice(6));
          if (predicate(frame)) return frame;
        } else {
          const { done, value } = await reader.read();
          assert.equal(done, false, 'SSE ended before the expected event');
          pending += decoder.decode(value, { stream: true });
        }
      }
    },
  };
}

test('browser session cookies authenticate REST and live streams, with stale-tab and origin checks', async (t) => {
  const account = (name) => request('/api/register', { Origin: origin }, { ...credentials(name), client: 'browser' });
  const first = await account('cookiealice');
  assert.equal(first.status, 201);
  const setCookie = first.headers.get('set-cookie');
  assert.match(setCookie, /^chat-session=/);
  assert.match(setCookie, /; HttpOnly; SameSite=Strict;/);
  const { user, token } = await first.json();
  assert.equal(token, undefined, 'browser JS never receives the bearer token');
  const cookie = setCookie.split(';')[0];
  const browser = { Cookie: cookie, Origin: origin, 'X-Chat-User': user.id };
  assert.equal((await request('/api/me', browser)).status, 200);
  assert.equal((await request('/api/me', { ...browser, 'X-Chat-User': 'another-user' })).status, 401);
  assert.equal((await request('/api/me', { ...browser, Origin: 'http://other.example' })).status, 403);

  const socket = openSocket(t, browser, '/ws?user=' + user.id);
  await once(socket, 'open');
  const stream = await request('/sse?user=' + user.id, browser);
  assert.equal(stream.status, 200);
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
  const closed = once(socket, 'close');
  const other = await request('/api/register', browser, { ...credentials('cookiebob'), client: 'browser' });
  assert.equal(other.status, 201);
  assert.equal((await closed)[0], 4001);
  const replacement = { ...browser, Cookie: other.headers.get('set-cookie').split(';')[0] };
  assert.equal((await request('/api/me', browser)).status, 401);
  assert.equal((await request('/api/me', replacement)).status, 401);
  const logout = await request('/api/logout', { ...replacement, 'X-Chat-User': (await other.json()).user.id }, undefined, 'POST');
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  await stream.body.cancel();
});

test('mixed-protocol group traffic preserves ciphertext, dedupes retries and replays offline history', async (t) => {
  const [alice, bob, charlie, outsider] = await Promise.all(['alicegroup', 'bobgroup', 'charliegroup', 'outsider'].map(register));
  const group = await (await request('/api/groups', bearer(alice.token), {
    name: 'Networks team', memberIds: [bob.user.id, charlie.user.id],
  })).json();

  const ws = openSocket(t, bearer(alice.token));
  await once(ws, 'open');
  const sseResponse = await request('/sse', bearer(bob.token));
  assert.equal(sseResponse.status, 200);
  const events = readEvents(sseResponse);
  t.after(() => events.close());

  const key = nacl.randomBytes(nacl.secretbox.keyLength);
  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const plaintext = 'Only group devices can read this message';
  const box = nacl.secretbox(new TextEncoder().encode(plaintext), nonce, key);
  const frame = { type: 'message', payload: {
    messageId: 'encrypted-group-message', conversationId: group.id,
    text: Buffer.from(box).toString('base64'), nonce: Buffer.from(nonce).toString('base64'),
    encrypted: true, sentAt: Date.now(), senderId: outsider.user.id,
  } };
  const ack = waitForFrame(ws, (value) => value.type === 'ack' && value.messageId === frame.payload.messageId);
  ws.send(JSON.stringify(frame));
  const accepted = await ack;
  const received = (await events.next((value) => value.type === 'message')).payload;
  assert.equal(received.senderId, alice.user.id, 'the session supplies the real sender');
  assert.equal(received.text, frame.payload.text);
  assert.equal(new TextDecoder().decode(nacl.secretbox.open(
    Buffer.from(received.text, 'base64'), Buffer.from(received.nonce, 'base64'), key,
  )), plaintext);

  const retry = await request('/api/send', bearer(alice.token), frame);
  assert.deepEqual(await retry.json(), { ...accepted, duplicate: true });
  const collision = await request('/api/send', bearer(alice.token), {
    ...frame, payload: { ...frame.payload, text: 'another message', encrypted: false, nonce: null },
  });
  assert.equal(collision.status, 409);

  const historyPath = '/api/conversations/' + group.id + '/messages';
  assert.equal((await request(historyPath, bearer(outsider.token))).status, 403);
  assert.equal((await request('/api/send', bearer(outsider.token), frame)).status, 403);
  const history = await (await request('/api/messages/missed?since=0', bearer(charlie.token))).json();
  assert.deepEqual(history.map((message) => message.messageId), [received.messageId]);
  assert.deepEqual(await (await request('/api/messages/missed?since=0', bearer(outsider.token))).json(), []);

  const database = new DatabaseSync(process.env.DB_FILE, { readOnly: true });
  try {
    const row = database.prepare('SELECT text, nonce, encrypted FROM messages WHERE message_id = ?').get(received.messageId);
    assert.equal(row.text, received.text);
    assert.equal(row.nonce, received.nonce);
    assert.equal(row.encrypted, 1);
    assert.equal(database.prepare('SELECT 1 FROM sessions WHERE token = ?').get(alice.token), undefined);
  } finally {
    database.close();
  }

  const returnFrame = { type: 'message', payload: {
    messageId: 'return-from-post', conversationId: group.id, text: 'Back from HTTP POST',
  } };
  const returned = waitForFrame(ws, (value) => value.payload?.messageId === returnFrame.payload.messageId);
  assert.equal((await request('/api/send', bearer(bob.token), returnFrame)).status, 200);
  assert.equal((await returned).payload.text, returnFrame.payload.text);
  const receipt = { type: 'receipt', requestId: 'receipt-1', status: 'read', conversationId: group.id, messageIds: ['return-from-post'] };
  for (const requestId of ['receipt-1', 'receipt-2']) {
    const confirmation = waitForFrame(ws, (value) => value.type === 'receiptAck' && value.requestId === requestId);
    ws.send(JSON.stringify({ ...receipt, requestId }));
    assert.deepEqual((await confirmation).messageIds, ['return-from-post']);
  }
  const updates = await (await request('/api/messages/missed?since=' + accepted.serverTime, bearer(bob.token))).json();
  assert.deepEqual(updates[0].readBy, [alice.user.id]);
  const { activeConnections, acceptedByTransport, duplicateSends, last60Seconds } =
    await (await request('/api/stats', bearer(alice.token))).json();
  assert.deepEqual(activeConnections, { total: 2, ws: 1, sse: 1 });
  assert.deepEqual(acceptedByTransport, { ws: 1, post: 1 });
  assert.equal(duplicateSends, 1);
  assert.ok(last60Seconds.acceptedPerSecond > 0 && last60Seconds.deliveredPerSecond > 0);
});

test('HTTP and WebSocket reject malformed input without interrupting valid traffic', async (t) => {
  const account = await register('badinput');
  const auth = bearer(account.token);
  assert.equal((await request('/api/groups', auth, null)).status, 400);
  assert.equal((await request('/api/messages/missed?since=-1', auth)).status, 400);
  assert.equal((await request('/api/send', auth, { type: 'receipt' })).status, 400);
  assert.equal((await request('/api/send', auth, { padding: 'a'.repeat(2 * 1024 * 1024) })).status, 413);
  assert.equal((await request('/api/messages/missed?since=NaN', auth)).status, 400);

  const socket = openSocket(t, auth);
  await once(socket, 'open');
  const error = waitForFrame(socket, (value) => value.type === 'error');
  socket.send('null');
  assert.match((await error).message, /JSON object/);
  assert.equal((await request('/health')).status, 200);
  assert.equal((await request('/api/me', auth)).status, 200);
});

test('WebSocket probes are correlated, confined to their socket, and respect session expiry', async (t) => {
  const { user, token } = await register('probeuser');
  const auth = bearer(token);
  const socket = openSocket(t, auth);
  const other = openSocket(t, auth);
  const frames = [];
  const otherFrames = [];
  socket.on('message', (raw) => frames.push(JSON.parse(raw)));
  other.on('message', (raw) => otherFrames.push(JSON.parse(raw)));
  await Promise.all([once(socket, 'open'), once(other, 'open')]);

  const invalid = waitForFrame(socket, ({ type }) => type === 'error');
  socket.send(JSON.stringify({ type: 'ping' }));
  assert.deepEqual(await invalid, { type: 'error', message: 'Invalid requestId' });

  const beforeProbe = await (await request('/api/stats', auth)).json();
  const probe = (target, requestId) => {
    const pong = waitForFrame(target, (frame) => frame.type === 'pong' && frame.requestId === requestId);
    target.send(JSON.stringify({ type: 'ping', requestId }));
    return pong;
  };
  assert.deepEqual(await probe(socket, 'probe-1'), { type: 'pong', requestId: 'probe-1' });
  assert.deepEqual(await probe(other, 'probe-2'), { type: 'pong', requestId: 'probe-2' });
  assert.deepEqual(otherFrames.filter(({ type }) => type === 'pong').map(({ requestId }) => requestId), ['probe-2']);
  assert.deepEqual(await (await request('/api/messages/missed?since=0', auth)).json(), []);
  const afterProbe = await (await request('/api/stats', auth)).json();
  assert.equal(afterProbe.acceptedMessages, beforeProbe.acceptedMessages);
  assert.equal(afterProbe.acknowledgements, beforeProbe.acknowledgements);
  assert.deepEqual(afterProbe.deliveredEvents, beforeProbe.deliveredEvents);

  const database = new DatabaseSync(process.env.DB_FILE);
  try {
    database.prepare('UPDATE sessions SET created_at = 0 WHERE user_id = ?').run(user.id);
  } finally {
    database.close();
  }
  const closed = once(socket, 'close');
  socket.send(JSON.stringify({ type: 'ping', requestId: 'expired-probe' }));
  assert.equal((await closed)[0], 4001);
  assert.deepEqual(frames.filter(({ type }) => type === 'pong').map(({ requestId }) => requestId), ['probe-1']);
});

test('WebSocket replacement retires only the matching client in the same session', async (t) => {
  const { token } = await register('recoveryscope');
  const auth = bearer(token);
  const login = await request('/api/login', {}, credentials('recoveryscope'));
  assert.equal(login.status, 200);
  const otherAuth = bearer((await login.json()).token);
  const socket = openSocket(t, auth, '/ws?clientId=browser-a');
  const sibling = openSocket(t, auth, '/ws?clientId=browser-b');
  const otherSession = openSocket(t, otherAuth, '/ws?clientId=browser-a');
  const legacy = openSocket(t, auth);
  await Promise.all([socket, sibling, otherSession, legacy].map((ws) => once(ws, 'open')));

  const retired = once(socket, 'close', { signal: AbortSignal.timeout(3000) });
  const replacement = openSocket(t, auth, '/ws?clientId=browser-a');
  await once(replacement, 'open');
  await retired;

  const invalid = openSocket(t, auth, '/ws?clientId=');
  assert.equal((await once(invalid, 'close', { signal: AbortSignal.timeout(3000) }))[0], 1008);
  for (const ws of [replacement, sibling, otherSession, legacy]) {
    const pong = waitForFrame(ws, ({ type }) => type === 'pong');
    ws.send(JSON.stringify({ type: 'ping', requestId: 'still-connected' }));
    assert.deepEqual(await pong, { type: 'pong', requestId: 'still-connected' });
  }
  const { activeConnections } = await (await request('/api/stats', auth)).json();
  assert.deepEqual(activeConnections, { total: 4, ws: 4, sse: 0 });
});

test('an interrupted database write receives no acknowledgement and can be retried', async () => {
  const [alice, bob] = await Promise.all(['faultalice', 'faultbob'].map(register));
  const auth = bearer(alice.token);
  const conversation = await (await request('/api/conversations/private', auth, { userId: bob.user.id })).json();
  const frame = { type: 'message', payload: { messageId: 'db-failure', conversationId: conversation.id, text: 'retry me' } };
  const database = new DatabaseSync(process.env.DB_FILE);
  try {
    database.exec(`
      CREATE TRIGGER simulated_message_write_failure BEFORE INSERT ON messages
      WHEN NEW.message_id = 'db-failure' BEGIN SELECT RAISE(ABORT, 'Test write failure'); END;
    `);
    const failed = await request('/api/send', auth, frame);
    assert.equal(failed.status, 500);
    assert.deepEqual(await failed.json(), { error: 'Server error' });
    assert.deepEqual(await (await request('/api/messages/missed?since=0', auth)).json(), []);
    database.exec('DROP TRIGGER simulated_message_write_failure');
    const retry = await request('/api/send', auth, frame);
    assert.equal(retry.status, 200);
    assert.equal((await retry.json()).messageId, 'db-failure');
  } finally {
    database.close();
  }
});

test('graceful restart migrates earlier sessions and preserves message history', async () => {
  const [alice, bob] = await Promise.all(['restartalice', 'restartbob'].map(register));
  const conversation = await (await request('/api/conversations/private', bearer(alice.token), { userId: bob.user.id })).json();
  const sent = await request('/api/send', bearer(alice.token), {
    type: 'message', payload: { messageId: 'through-restart', conversationId: conversation.id, text: 'save me' },
  });
  assert.equal(sent.status, 200);
  const database = new DatabaseSync(process.env.DB_FILE);
  database.prepare('UPDATE sessions SET token = ? WHERE user_id = ?').run(bob.token, bob.user.id);
  database.close();

  await server.stop();
  await server.stop();
  server = await require('../src/server').start();
  origin = 'http://127.0.0.1:' + server.address.port;
  const result = await request('/api/messages/missed?since=0', bearer(bob.token));
  assert.equal(result.status, 200);
  assert.deepEqual((await result.json()).map(({ messageId }) => messageId), ['through-restart']);
  const reopened = new DatabaseSync(process.env.DB_FILE, { readOnly: true });
  try {
    assert.match(reopened.prepare('SELECT token FROM sessions WHERE user_id = ?').get(bob.user.id).token, /^sha256:/);
  } finally {
    reopened.close();
  }
});

'use strict';

const assert = require('node:assert/strict');
const { on, once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { after, before, test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const { start } = require('../src/server');

let directory;
let server;
let origin;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'chat-heartbeat-'));
  Object.assign(process.env, {
    HOST: '127.0.0.1', PORT: '0', HTTPS_PORT: 'off', TLS_CERT: '', TLS_KEY: '', DB_FILE: join(directory, 'test.db'),
  });
  server = await start();
  origin = 'http://127.0.0.1:' + server.address.port;
});

after(async () => {
  try {
    await server?.stop();
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});

async function request(path, token, { body, status = 200, signal = AbortSignal.timeout(3000) } = {}) {
  const response = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  assert.equal(response.status, status, path);
  return response;
}

async function register(username) {
  return (await request('/api/register', null, {
    status: 201, body: { username, password: 'heartbeat-test' },
  })).json();
}

function openWebSocket(t, token, autoPong = true) {
  const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws', {
    headers: { Authorization: `Bearer ${token}` }, autoPong,
  });
  t.after(() => socket.terminate());
  return socket;
}

async function openSse(t, token) {
  const response = await request('/sse', token, { signal: t.signal });
  const reader = response.body.getReader();
  t.after(() => reader.cancel().catch(() => {}));
  return reader;
}

async function readSseMessage(reader, id) {
  const decoder = new TextDecoder();
  let pending = '';
  while (true) {
    const { done, value } = await reader.read();
    assert.equal(done, false, 'SSE closed before delivery');
    pending += decoder.decode(value, { stream: true });
    const records = pending.split('\n\n');
    pending = records.pop();
    for (const record of records) {
      if (record.startsWith('data: ')) {
        const frame = JSON.parse(record.slice(6));
        if (frame.type === 'message' && frame.payload.messageId === id) return frame.payload;
      }
    }
  }
}

async function expectStats(token, ws, sse, users, timeout = 1500) {
  const expected = { activeConnections: { total: ws + sse, ws, sse }, onlineUsers: users };
  const end = performance.now() + timeout;
  let actual;
  do {
    const { activeConnections, openConnections, onlineUsers } = await (await request('/api/stats', token)).json();
    assert.equal(openConnections, activeConnections.total);
    actual = { activeConnections, onlineUsers };
    if (activeConnections.ws === ws && activeConnections.sse === sse && onlineUsers === users) break;
    await delay(40);
  } while (performance.now() < end);
  assert.deepEqual(actual, expected);
}

test('missed WebSocket pongs reap the silent socket within two heartbeat ticks and leave peers working', { timeout: 15_000 }, async (t) => {
  const [alice, bob, silent] = await Promise.all(['heartbeat_alice', 'heartbeat_bob', 'heartbeat_silent'].map(register));
  const { id: conversationId } = await (await request('/api/conversations/private', alice.token, {
    body: { userId: bob.user.id },
  })).json();
  await request('/api/conversations/private', alice.token, { body: { userId: silent.user.id } });

  const healthy = openWebSocket(t, alice.token);
  const unresponsive = openWebSocket(t, silent.token, false);
  let healthyPings = 0;
  const received = [];
  healthy.on('ping', () => { healthyPings++; });
  healthy.on('message', (data) => { received.push(JSON.parse(data)); });
  const [,, events] = await Promise.all([
    once(healthy, 'open'), once(unresponsive, 'open'), openSse(t, bob.token),
  ]);
  await expectStats(alice.token, 2, 1, 3);

  // Answer one ping, then leave TCP open and stop replying, as after silent link loss.
  const [ping] = await once(unresponsive, 'ping', { signal: AbortSignal.timeout(4000) });
  unresponsive.pong(ping);
  const lostAt = performance.now();
  const send = (messageId) => ({ type: 'message', payload: { messageId, conversationId, text: messageId } });
  const [closed, , delivery] = await Promise.all([
    once(unresponsive, 'close', { signal: AbortSignal.timeout(7000) }),
    expectStats(alice.token, 1, 1, 2, 7000),
    (async () => {
      healthy.send(JSON.stringify(send('during-stale-socket')));
      return readSseMessage(events, 'during-stale-socket');
    })(),
  ]);
  const elapsed = performance.now() - lostAt;
  assert.ok(elapsed <= 7200, `actual close and metrics cleanup took ${elapsed.toFixed(0)} ms`);
  t.diagnostic(`Actual close and metrics cleanup took ${elapsed.toFixed(0)} ms on loopback`);
  assert.equal(closed[0], 1006, 'the server terminated the socket without a close handshake');
  assert.equal(delivery.text, 'during-stale-socket');
  assert.ok(healthyPings >= 2, 'the healthy socket kept answering idle control pings');

  const users = await (await request('/api/users', alice.token)).json();
  const offline = users.find((user) => user.id === silent.user.id);
  assert.equal(offline.online, false);
  assert.ok(offline.lastSeen > 0);
  await request('/api/send', bob.token, { body: send('after-stale-socket') });
  // A correlated probe follows the POST delivery on the original healthy socket.
  healthy.send(JSON.stringify({ type: 'ping', requestId: 'still-connected' }));
  for await (const [raw] of on(healthy, 'message', { signal: t.signal })) {
    const frame = JSON.parse(raw);
    if (frame.type === 'pong' && frame.requestId === 'still-connected') break;
  }
  assert.deepEqual(received.filter((frame) => frame.type === 'message').map((frame) => frame.payload.text), ['after-stale-socket']);
});

test('abrupt WebSocket and SSE closes remove real streams, keeping a multi-stream user online until the last closes', { timeout: 10_000 }, async (t) => {
  const [observer, client] = await Promise.all(['heartbeat_observer', 'heartbeat_client'].map(register));
  const remaining = openWebSocket(t, observer.token);
  const departing = openWebSocket(t, client.token);
  const [,, stream] = await Promise.all([
    once(remaining, 'open'), once(departing, 'open'), openSse(t, client.token),
  ]);
  await expectStats(observer.token, 2, 1, 2);

  departing.terminate();
  await expectStats(observer.token, 1, 1, 2);
  await stream.cancel();
  await expectStats(observer.token, 1, 0, 1);
  assert.equal(remaining.readyState, WebSocket.OPEN);
});

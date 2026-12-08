'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, rmdir, unlink } = require('node:fs/promises');
const { ServerResponse, request } = require('node:http');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { openEventStream, openWebSocket, requestJson, startFixture } = require('./fixtures');

function textMessage(clientMessageId, id = 'bob', kind = 'user') {
  return { clientMessageId, to: { kind, id }, payload: { kind: 'text', text: `Message ${clientMessageId}` } };
}

function byClientId(clientMessageId) {
  return frame => frame.event === 'message' && frame.data.message.clientMessageId === clientMessageId;
}

function httpSend(fixture, id, body) {
  return requestJson(fixture.baseUrl, '/api/v1/messages', { method: 'POST', token: fixture.token(id), body });
}

function history(fixture, id, query = '') {
  return requestJson(fixture.baseUrl, `/api/v1/history${query}`, { token: fixture.token(id) });
}

async function connect(fixture, id, protocol, options) {
  const open = protocol === 'ws' ? openWebSocket : openEventStream;
  return open(fixture.baseUrl, { token: fixture.token(id), ...options });
}

async function expectActiveCount(fixture, expected) {
  let metrics;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const response = await requestJson(fixture.baseUrl, '/api/v1/metrics', { token: fixture.token('alice') });
    assert.equal(response.status, 200);
    metrics = response.data;
    if (metrics.activeConnections.total === expected) return metrics;
    await delay(25);
  }
  assert.equal(metrics.activeConnections.total, expected);
}

test('WS and POST/SSE exchange messages in all four transport combinations', { timeout: 15000 }, async t => {
  const fixture = await startFixture({ heartbeatMs: 100 });
  t.after(() => fixture.stop());
  assert.equal((await requestJson(fixture.baseUrl, '/health')).status, 200);

  const [aliceWs, bobWs, aliceSse, bobSse] = await Promise.all([
    connect(fixture, 'alice', 'ws'), connect(fixture, 'bob', 'ws'),
    connect(fixture, 'alice', 'sse'), connect(fixture, 'bob', 'sse'),
  ]);
  assert.equal(aliceWs.ready.data.userId, 'alice');
  assert.equal(bobSse.ready.data.userId, 'bob');
  assert.notEqual(aliceWs.ready.data.sessionId, aliceSse.ready.data.sessionId);

  const [wsSend, httpResponse] = await Promise.all([
    aliceWs.request('send', textMessage('from-ws')),
    httpSend(fixture, 'bob', textMessage('from-post', 'alice')),
  ]);
  assert.equal(wsSend.event, 'accepted');
  assert.equal(httpResponse.status, 201);
  const [wsToWs, wsToSse, postToWs, postToSse] = await Promise.all([
    bobWs.next(byClientId('from-ws')), bobSse.next(byClientId('from-ws')),
    aliceWs.next(byClientId('from-post')), aliceSse.next(byClientId('from-post')),
  ]);
  assert.deepEqual(wsToWs.data, wsToSse.data);
  assert.deepEqual(postToWs.data, postToSse.data);
  assert.equal(wsToWs.data.message.id, wsSend.data.receipt.messageId);
  assert.equal(postToWs.data.message.id, httpResponse.data.receipt.messageId);
  assert.equal(wsToWs.data.message.senderId, 'alice');
  assert.equal(postToWs.data.message.senderId, 'bob');
  assert.equal(wsToSse.id, String(wsToSse.data.sequence));

  const metrics = await expectActiveCount(fixture, 4);
  assert.deepEqual(metrics.activeConnections, { ws: 2, sse: 2, total: 4 });
  assert.equal(metrics.acceptedMessages, 2);
  assert.ok(metrics.deliveredEvents.ws >= 2);
  assert.ok(metrics.deliveredEvents.sse >= 2);
  assert.ok(metrics.last60Seconds.acceptedPerSecond > 0);
  assert.ok(metrics.last60Seconds.deliveredPerSecond > 0);

  await Promise.all([aliceWs.close(true), bobSse.close()]);
  await expectActiveCount(fixture, 2);
  const stillActive = await bobWs.request('send', textMessage('after-closes', 'alice'));
  assert.equal(stillActive.event, 'accepted');
  assert.equal((await aliceSse.next(byClientId('after-closes'))).data.message.senderId, 'bob');
});

test('malformed input and unauthorized connections do not prevent valid traffic', { timeout: 15000 }, async t => {
  const fixture = await startFixture();
  t.after(() => fixture.stop());
  const auth = { token: fixture.token('alice'), method: 'POST' };
  const endpoint = '/api/v1/messages';

  await assert.rejects(openWebSocket(fixture.baseUrl, { token: 'bad' }), /401|403/u);
  await assert.rejects(openEventStream(fixture.baseUrl), /401|403/u);
  const unauthenticated = await requestJson(fixture.baseUrl, endpoint, { method: 'POST', body: textMessage('no-token') });
  assert.equal(unauthenticated.status, 401);
  assert.equal(typeof unauthenticated.data.error.code, 'string');

  const badJson = await requestJson(fixture.baseUrl, endpoint, { ...auth, raw: '{' });
  assert.equal(badJson.status, 400);
  assert.equal(typeof badJson.data.error.message, 'string');
  const invalidMessages = [
    { ...textMessage('empty'), payload: { kind: 'text', text: '' } },
    textMessage('invalid id with spaces'),
    { ...textMessage('unknown-kind'), to: { kind: 'unrecognized', id: 'bob' } },
    { ...textMessage('spoofed-sender'), senderId: 'mallory' },
  ];
  for (const body of invalidMessages) {
    const result = await requestJson(fixture.baseUrl, endpoint, { ...auth, body });
    assert.equal(result.status, 400);
    assert.equal(typeof result.data.error.code, 'string');
  }
  const unknown = await httpSend(fixture, 'alice', textMessage('unknown-user', 'does-not-exist'));
  assert.equal(unknown.status, 404);

  const alice = await connect(fixture, 'alice', 'ws');
  alice.socket.send('not-json');
  assert.equal((await alice.next(frame => frame.event === 'error')).event, 'error');
  const unsupported = await alice.request('unknown');
  assert.equal(unsupported.event, 'error');
  assert.equal(typeof unsupported.data.error.code, 'string');
  assert.equal((await alice.request('send', textMessage('valid-after-error'))).event, 'accepted');
});

test('group fanout authorizes the sender and preserves opaque encrypted payloads', { timeout: 15000 }, async t => {
  const fixture = await startFixture();
  t.after(() => fixture.stop());
  const [bob, carol, mallory] = await Promise.all([
    connect(fixture, 'bob', 'sse'), connect(fixture, 'carol', 'ws'), connect(fixture, 'mallory', 'ws'),
  ]);
  const payload = {
    kind: 'encrypted', algorithm: 'AES-256-GCM', keyId: 'team-1',
    nonce: 'MTIzNDU2Nzg5MDEy', ciphertext: 'dGVzdC1jaXBoZXJ0ZXh0',
  };
  const group = { ...textMessage('encrypted-group', 'team', 'group'), payload };
  const denied = await httpSend(fixture, 'mallory', group);
  assert.ok([403, 404].includes(denied.status));
  const accepted = await httpSend(fixture, 'alice', group);
  assert.equal(accepted.status, 201);
  const deliveries = await Promise.all([bob.next(byClientId(group.clientMessageId)), carol.next(byClientId(group.clientMessageId))]);
  for (const delivery of deliveries) {
    assert.equal(delivery.data.message.senderId, 'alice');
    assert.deepEqual(delivery.data.message.payload, payload);
    assert.deepEqual(delivery.data.message.to, group.to);
  }
  assert.deepEqual((await history(fixture, 'mallory')).data.entries, []);
  const guessedId = await mallory.request('ack', { messageId: accepted.data.receipt.messageId });
  assert.equal(guessedId.event, 'error');
  await assert.rejects(mallory.next(byClientId(group.clientMessageId), 120), /Timed out/u);

  await carol.close(true);
  const offlineGroup = textMessage('offline-group', 'team', 'group');
  const offlineReceipt = await httpSend(fixture, 'alice', offlineGroup);
  assert.equal(offlineReceipt.status, 201);
  const reconnected = await connect(fixture, 'carol', 'sse', { after: accepted.data.receipt.sequence });
  const replayed = await reconnected.next(byClientId(offlineGroup.clientMessageId));
  assert.equal(replayed.data.message.id, offlineReceipt.data.receipt.messageId);
});

test('concurrent retries return one receipt and conflicting reuse is rejected', { timeout: 15000 }, async t => {
  const fixture = await startFixture();
  t.after(() => fixture.stop());
  const alice = await connect(fixture, 'alice', 'ws');
  const message = textMessage('stable-id');
  const [ws, http] = await Promise.all([alice.request('send', message), httpSend(fixture, 'alice', message)]);
  assert.equal(ws.event, 'accepted');
  assert.ok([200, 201].includes(http.status));
  const receipts = [ws.data.receipt, http.data.receipt];
  assert.equal(receipts[0].messageId, receipts[1].messageId);
  assert.equal(receipts[0].sequence, receipts[1].sequence);
  assert.deepEqual(receipts.map(receipt => receipt.duplicate).sort(), [false, true]);

  const conflict = await httpSend(fixture, 'alice', { ...message, payload: { kind: 'text', text: 'Changed' } });
  assert.equal(conflict.status, 409);
  assert.equal((await history(fixture, 'bob')).data.entries.length, 1);
  assert.equal((await history(fixture, 'alice')).data.entries.length, 1);
  const metrics = await expectActiveCount(fixture, 1);
  assert.equal(metrics.acceptedMessages, 1);
  assert.equal(metrics.duplicateSends, 1);
});

test('offline history and acknowledgements survive reconnect and server restart', { timeout: 20000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'messaging-transport-'));
  const filename = join(directory, 'mailbox.sqlite');
  let fixture;
  t.after(async () => {
    try {
      await fixture?.stop();
    } finally {
      for (const path of [filename, `${filename}-shm`, `${filename}-wal`]) {
        await unlink(path).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      await rmdir(directory);
    }
  });

  fixture = await startFixture({ filename });
  const first = (await httpSend(fixture, 'alice', textMessage('first-offline'))).data.receipt;
  const second = (await httpSend(fixture, 'alice', textMessage('second-offline'))).data.receipt;
  assert.ok(second.sequence > first.sequence);

  const bobSse = await connect(fixture, 'bob', 'sse');
  const firstEvent = await bobSse.next(frame => frame.event === 'message');
  const secondEvent = await bobSse.next(frame => frame.event === 'message');
  assert.equal(firstEvent.data.message.id, first.messageId);
  assert.equal(secondEvent.data.message.id, second.messageId);
  const ackPath = `/api/v1/messages/${first.messageId}/ack`;
  const httpAck = await requestJson(fixture.baseUrl, ackPath, { method: 'POST', token: fixture.token('bob'), body: {} });
  assert.equal(httpAck.status, 200);
  assert.ok(Number.isFinite(Date.parse(httpAck.data.ack.acknowledgedAt)));

  await fixture.stop();
  fixture = undefined;
  await bobSse.closed;

  fixture = await startFixture({ filename });
  const bobWs = await connect(fixture, 'bob', 'ws', { after: first.sequence });
  const replayed = await bobWs.next(frame => frame.event === 'message');
  assert.equal(replayed.data.message.id, second.messageId);
  assert.equal(replayed.data.acknowledgedAt, null);
  const secondAck = await bobWs.request('ack', { messageId: second.messageId });
  const duplicateAck = await bobWs.request('ack', { messageId: second.messageId });
  assert.equal(secondAck.event, 'acked');
  assert.deepEqual(duplicateAck.data.ack, secondAck.data.ack);
  const pageOne = (await history(fixture, 'bob', '?limit=1')).data;
  assert.equal(pageOne.hasMore, true);
  assert.equal(pageOne.nextAfter, first.sequence);
  assert.equal(pageOne.entries[0].acknowledgedAt, httpAck.data.ack.acknowledgedAt);
  const pageTwo = (await history(fixture, 'bob', `?after=${pageOne.nextAfter}&limit=1`)).data;
  assert.equal(pageTwo.hasMore, false);
  assert.equal(pageTwo.entries[0].acknowledgedAt, secondAck.data.ack.acknowledgedAt);
  assert.equal(pageTwo.nextAfter, second.sequence);

  const duplicate = await httpSend(fixture, 'alice', textMessage('first-offline'));
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.receipt.messageId, first.messageId);
  assert.equal((await history(fixture, 'bob')).data.entries.length, 2);
});

test('paged replay stays ordered while a new message arrives', { timeout: 20000 }, async t => {
  const fixture = await startFixture();
  t.after(() => fixture.stop());
  const alice = await connect(fixture, 'alice', 'ws');
  const receipts = [];
  for (let index = 0; index < 55; index += 1) {
    const accepted = await alice.request('send', textMessage(`backlog-${index}`));
    assert.equal(accepted.event, 'accepted');
    receipts.push(accepted.data.receipt);
  }

  const bob = await connect(fixture, 'bob', 'sse', {
    after: receipts[0].sequence,
    lastEventId: receipts.at(-1).sequence,
  });
  const liveAccepted = await httpSend(fixture, 'alice', textMessage('live-during-replay'));
  assert.equal(liveAccepted.status, 201);
  const expected = [...receipts.slice(1), liveAccepted.data.receipt];
  for (const receipt of expected) {
    const message = await bob.next(frame => frame.event === 'message');
    assert.equal(message.data.message.id, receipt.messageId);
    assert.equal(message.data.sequence, receipt.sequence);
  }
  await assert.rejects(bob.next(frame => frame.event === 'message', 120), /Timed out/u);
});

test('expired or revoked sessions close their streams and keep other sessions active', { timeout: 15000 }, async t => {
  let revoked = false;
  const fixture = await startFixture({
    heartbeatMs: 50,
    verifySession(token) {
      if (token === 'alice-session') return { userId: 'alice' };
      if (token === 'bob-session' && !revoked) return { userId: 'bob' };
      if (token === 'expired') return { userId: 'bob', expiresAt: Date.now() - 1000 };
      if (token === 'invalid-expiry') return { userId: 'bob', expiresAt: null };
      return null;
    },
  });
  t.after(() => fixture.stop());
  await assert.rejects(openEventStream(fixture.baseUrl, { token: 'expired' }), /401/u);
  await assert.rejects(openEventStream(fixture.baseUrl, { token: 'invalid-expiry' }), /401/u);
  const [alice, bobWs, bobSse] = await Promise.all([
    openWebSocket(fixture.baseUrl, { token: 'alice-session' }),
    openWebSocket(fixture.baseUrl, { token: 'bob-session' }),
    openEventStream(fixture.baseUrl, { token: 'bob-session' }),
  ]);
  revoked = true;
  await Promise.all([bobWs.closed, bobSse.closed]);
  assert.equal((await alice.request('ping')).event, 'pong');
  const metrics = await requestJson(fixture.baseUrl, '/api/v1/metrics', { token: 'alice-session' });
  assert.deepEqual(metrics.data.activeConnections, { ws: 1, sse: 0, total: 1 });
});

test('browser session cookies work on both transports with the same origin', { timeout: 15000 }, async t => {
  const fixture = await startFixture();
  t.after(() => fixture.stop());
  const alice = { cookie: `session=${fixture.token('alice')}` };
  const bob = { cookie: `session=${fixture.token('bob')}` };
  const wrongOrigin = 'https://other.invalid';
  await assert.rejects(openWebSocket(fixture.baseUrl, { ...alice, origin: wrongOrigin }), /403/u);
  await assert.rejects(openEventStream(fixture.baseUrl, { ...bob, origin: wrongOrigin }), /403/u);
  const denied = await requestJson(fixture.baseUrl, '/api/v1/messages', {
    ...alice, method: 'POST', origin: wrongOrigin, body: textMessage('cross-origin'),
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.data.error.code, 'forbidden_origin');

  const [ws, sse] = await Promise.all([
    openWebSocket(fixture.baseUrl, { ...alice, origin: fixture.baseUrl }),
    openEventStream(fixture.baseUrl, { ...bob, origin: fixture.baseUrl }),
  ]);
  assert.equal(ws.ready.data.userId, 'alice');
  assert.equal(sse.ready.data.userId, 'bob');
  const sent = await requestJson(fixture.baseUrl, '/api/v1/messages', {
    ...alice, method: 'POST', origin: fixture.baseUrl, body: textMessage('same-origin'),
  });
  assert.equal(sent.status, 201);
  assert.equal((await sse.next(byClientId('same-origin'))).data.message.id, sent.data.receipt.messageId);
});

test('sessions revoked while the directory resolves cannot commit HTTP or WS sends', { timeout: 10000 }, async t => {
  const directoryStarted = Promise.withResolvers();
  const directoryResult = Promise.withResolvers();
  let lookups = 0;
  let revoked = false;
  const fixture = await startFixture({
    verifySession(token) {
      if (token === 'bob-session') return { userId: 'bob' };
      return token === 'alice-session' && !revoked ? { userId: 'alice' } : null;
    },
    userExists() {
      if (++lookups === 2) directoryStarted.resolve();
      return directoryResult.promise;
    },
  });
  t.after(() => fixture.stop());
  const alice = await openWebSocket(fixture.baseUrl, { token: 'alice-session' });
  const results = Promise.all([
    requestJson(fixture.baseUrl, '/api/v1/messages', {
      method: 'POST', token: 'alice-session', body: textMessage('revoked-post'),
    }),
    alice.request('send', textMessage('revoked-ws')),
  ]);
  await directoryStarted.promise;
  revoked = true;
  directoryResult.resolve(true);
  const [http, ws] = await results;
  assert.equal(http.status, 401);
  assert.equal(http.data.error.code, 'unauthorized');
  assert.equal(ws.event, 'error');
  assert.equal(ws.data.error.code, 'unauthorized');
  const bobHistory = await requestJson(fixture.baseUrl, '/api/v1/history', { token: 'bob-session' });
  assert.deepEqual(bobHistory.data.entries, []);
});

test('a session revoked while a POST body streams cannot acknowledge a message', { timeout: 10000 }, async t => {
  const bodyStarted = Promise.withResolvers();
  let revoked = false;
  const fixture = await startFixture({
    verifySession(token) {
      if (token === 'alice-session') return { userId: 'alice' };
      if (token === 'bob-session' && !revoked) {
        bodyStarted.resolve();
        return { userId: 'bob' };
      }
      return null;
    },
  });
  t.after(() => fixture.stop());
  const seeded = await requestJson(fixture.baseUrl, '/api/v1/messages', {
    method: 'POST', token: 'alice-session', body: textMessage('ack-target'),
  });
  assert.equal(seeded.status, 201);
  const path = `/api/v1/messages/${seeded.data.receipt.messageId}/ack`;
  const ackResult = Promise.withResolvers();
  const ack = request(new URL(path, fixture.baseUrl), {
    method: 'POST', headers: { Authorization: 'Bearer bob-session', 'Content-Type': 'application/json' },
  }, (response) => {
    response.on('error', ackResult.reject);
    response.on('end', () => ackResult.resolve(response.statusCode));
    response.resume();
  });
  ack.on('error', ackResult.reject);
  ack.write('{');
  await bodyStarted.promise;
  revoked = true;
  ack.end('}');
  assert.equal(await ackResult.promise, 401);
  revoked = false;
  const bobHistory = await requestJson(fixture.baseUrl, '/api/v1/history', { token: 'bob-session' });
  assert.equal(bobHistory.data.entries[0].acknowledgedAt, null);
});

test('revoked WS and SSE subscribers receive no new delivery before the next heartbeat', { timeout: 10000 }, async t => {
  let revoked = false;
  const fixture = await startFixture({
    heartbeatMs: 60_000,
    verifySession(token) {
      if (token === 'alice-session') return { userId: 'alice' };
      return token === 'bob-session' && !revoked ? { userId: 'bob' } : null;
    },
  });
  t.after(() => fixture.stop());
  const bobAuth = { token: 'bob-session' };
  const [ws, sse] = await Promise.all([openWebSocket(fixture.baseUrl, bobAuth), openEventStream(fixture.baseUrl, bobAuth)]);
  const send = (id) => requestJson(fixture.baseUrl, '/api/v1/messages', {
    method: 'POST', token: 'alice-session', body: textMessage(id),
  });
  assert.equal((await send('before-revoke')).status, 201);
  await Promise.all([ws.next(byClientId('before-revoke')), sse.next(byClientId('before-revoke'))]);
  revoked = true;
  assert.equal((await send('after-revoke')).status, 201);
  await Promise.all([
    assert.rejects(ws.next(byClientId('after-revoke'), 1000), /closed/u),
    assert.rejects(sse.next(byClientId('after-revoke'), 1000), /closed|ended/u),
  ]);
  revoked = false;
  const bobHistory = await requestJson(fixture.baseUrl, '/api/v1/history', bobAuth);
  assert.deepEqual(bobHistory.data.entries.map(({ message }) => message.clientMessageId), ['before-revoke', 'after-revoke']);
});

test('HTTP validates media type, UTF-8 and the streamed request size', { timeout: 10000 }, async t => {
  const fixture = await startFixture();
  t.after(() => fixture.stop());
  const url = new URL('/api/v1/messages', fixture.baseUrl);
  const headers = { Authorization: `Bearer ${fixture.token('alice')}` };
  const media = await fetch(url, { method: 'POST', headers, body: '{}' });
  assert.equal(media.status, 415);
  assert.equal((await media.json()).error.code, 'unsupported_media_type');

  const invalidUtf8 = await requestJson(fixture.baseUrl, url.pathname, {
    method: 'POST', token: fixture.token('alice'), raw: Uint8Array.of(0xff),
  });
  assert.equal(invalidUtf8.status, 400);
  assert.equal(invalidUtf8.data.error.message, 'Use valid UTF-8');

  const streamed = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(64 * 1024));
      controller.enqueue(Uint8Array.of(0x20));
      controller.close();
    },
  });
  const tooLarge = await fetch(url, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: streamed, duplex: 'half',
  });
  assert.equal(tooLarge.status, 413);
  assert.equal((await tooLarge.json()).error.code, 'request_too_large');
  assert.equal((await httpSend(fixture, 'alice', textMessage('valid-after-body-errors'))).status, 201);
});

test('WS and SSE share connection capacity and release it on disconnect', { timeout: 10000 }, async t => {
  const fixture = await startFixture({ maxConnections: 2 });
  t.after(() => fixture.stop());
  const [ws, sse] = await Promise.all([connect(fixture, 'alice', 'ws'), connect(fixture, 'bob', 'sse')]);
  await assert.rejects(connect(fixture, 'carol', 'ws'), /503/u);
  await assert.rejects(connect(fixture, 'carol', 'sse'), /503/u);
  await ws.close(true);
  await expectActiveCount(fixture, 1);
  const replacement = await connect(fixture, 'carol', 'sse');
  assert.equal(replacement.ready.data.userId, 'carol');
  assert.deepEqual((await expectActiveCount(fixture, 2)).activeConnections, { ws: 0, sse: 2, total: 2 });
  await sse.close();
});

test('a stalled SSE write below the high-water mark is closed while WS stays live', { timeout: 10000 }, async t => {
  const fixture = await startFixture({ heartbeatMs: 50 });
  t.after(() => fixture.stop());
  const bobToken = fixture.token('bob');
  const originalWrite = ServerResponse.prototype.write;
  t.mock.method(ServerResponse.prototype, 'write', function (chunk, ...args) {
    if (this.req.headers.authorization === `Bearer ${bobToken}` &&
        typeof chunk === 'string' && chunk.includes('event: message\n')) {
      const callback = args.at(-1);
      this.once('close', () => callback(new Error('Simulated stalled write')));
      return true;
    }
    return originalWrite.call(this, chunk, ...args);
  });

  const [alice, bob] = await Promise.all([connect(fixture, 'alice', 'ws'), connect(fixture, 'bob', 'sse')]);
  assert.equal((await alice.request('send', textMessage('stall-bob'))).event, 'accepted');
  await assert.rejects(bob.next(byClientId('stall-bob'), 1000), /closed|ended/u);
  assert.equal((await alice.request('ping')).event, 'pong');
  assert.deepEqual((await expectActiveCount(fixture, 1)).activeConnections, { ws: 1, sse: 0, total: 1 });
});

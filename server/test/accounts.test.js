/**
 * Accounts and sessions, end to end against the real server:
 * password rules, and logout cutting off the live WebSocket and SSE connections.
 *
 * Run: npm test
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const WebSocket = require('ws');

const PORT = 3970 + Math.floor(Math.random() * 9); // different range from server.test.js (they run in parallel)
const BASE = `http://localhost:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-accounts-'));

let server;

before(async () => {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT, DB_FILE: path.join(TMP, 'test.db'), HTTPS_PORT: 'off', QUIET: '1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => d.toString().includes('running') && resolve());
    server.on('exit', (code) => reject(new Error(`server exited (code ${code}) before starting, port in use?`)));
  });
});

after(() => new Promise((resolve) => {
  server.on('exit', () => {
    fs.rmSync(TMP, { recursive: true, force: true });
    resolve();
  });
  server.kill();
}));

async function call(method, url, token, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** Resolves with the close code once the socket closes, or 'still open' after `ms`. */
function closeCodeOf(ws, ms = 2000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('still open'), ms);
    ws.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

/** Reads an SSE response until the server ends it. Resolves true if it ended, false if still open after `ms`. */
async function streamEnds(res, ms = 2000) {
  const reader = res.body.getReader();
  const ended = (async () => {
    while (!(await reader.read()).done) { /* keep reading */ }
    return true;
  })();
  return Promise.race([ended, new Promise((resolve) => setTimeout(() => resolve(false), ms))]);
}

test('passwords shorter than 6 characters are refused', async () => {
  const res = await call('POST', '/api/register', null, { username: 'shorty', password: '12345' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /6 characters/);
  assert.equal((await call('POST', '/api/register', null, { username: 'shorty', password: '123456' })).status, 201);
});

test('logout ends the token and closes its WebSocket and SSE connections', async () => {
  const { body: { token } } = await call('POST', '/api/register', null, { username: 'leaver', password: 'secret1' });

  const ws = new WebSocket(`ws://localhost:${PORT}/ws`, { headers: { Authorization: `Bearer ${token}` } });
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
  const sse = await fetch(`${BASE}/sse`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(sse.status, 200);

  const wsClosed = closeCodeOf(ws);
  const sseEnded = streamEnds(sse);
  assert.equal((await call('POST', '/api/logout', token)).status, 200);

  assert.equal(await wsClosed, 4001, 'WebSocket should be closed with code 4001');
  assert.equal(await sseEnded, true, 'SSE stream should be ended');
  assert.equal((await call('GET', '/api/me', token)).status, 401, 'token should no longer work');
});

test('GET /api/stats includes what is stored in the database', async () => {
  const { body: { token } } = await call('POST', '/api/register', null, { username: 'statsuser', password: 'secret1' });
  const { status, body } = await call('GET', '/api/stats', token);
  assert.equal(status, 200);
  assert.ok(body.storage.users >= 1);
  assert.ok(body.storage.activeSessions >= 1);
  for (const key of ['privateChats', 'groups', 'storedMessages', 'databaseBytes']) {
    assert.equal(typeof body.storage[key], 'number', key);
  }
});

test('logging out one device leaves the same user\'s other login working', async () => {
  await call('POST', '/api/register', null, { username: 'twophones', password: 'secret1' });
  const phone1 = (await call('POST', '/api/login', null, { username: 'twophones', password: 'secret1' })).body.token;
  const phone2 = (await call('POST', '/api/login', null, { username: 'twophones', password: 'secret1' })).body.token;

  const ws2 = new WebSocket(`ws://localhost:${PORT}/ws`, { headers: { Authorization: `Bearer ${phone2}` } });
  await new Promise((resolve, reject) => ws2.once('open', resolve).once('error', reject));
  const ws2Closed = closeCodeOf(ws2, 800);

  await call('POST', '/api/logout', phone1);
  assert.equal(await ws2Closed, 'still open');
  assert.equal((await call('GET', '/api/me', phone2)).status, 200);
  ws2.close();
});

'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, rmdir, unlink } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { launch } = require('../server');

const environment = { HOST: '127.0.0.1', PORT: '0', MESSAGING_DATABASE: ':memory:' };

function adapter() {
  let closeCount = 0;
  return {
    verifySession: () => null,
    userExists: () => false,
    close: () => { closeCount += 1; },
    closed: () => closeCount,
  };
}

test('invalid startup configuration closes the adapter', async () => {
  const services = adapter();
  await assert.rejects(launch(services, { ...environment, PORT: '-1' }), /PORT must be between 0 and 65535/);
  assert.equal(services.closed(), 1);
});

test('listener startup failure closes the adapter and the mailbox', async t => {
  const occupied = await launch(adapter(), environment);
  t.after(() => occupied.stop());
  const services = adapter();
  const close = t.mock.method(DatabaseSync.prototype, 'close');
  await assert.rejects(launch(services, { ...environment, PORT: String(occupied.address.port) }), {
    code: 'EADDRINUSE',
  });
  assert.equal(services.closed(), 1);
  assert.equal(close.mock.callCount(), 1);
  close.mock.restore();
});

test('an incompatible SQLite schema closes the database and the adapter', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'messaging-startup-'));
  const filename = join(directory, 'mailbox.sqlite');
  t.after(async () => {
    for (const path of [filename, `${filename}-shm`, `${filename}-wal`]) {
      await unlink(path).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    await rmdir(directory);
  });
  const database = new DatabaseSync(filename);
  try {
    database.exec('CREATE TABLE messages (sequence INTEGER PRIMARY KEY)');
  } finally {
    database.close();
  }

  const services = adapter();
  const close = t.mock.method(DatabaseSync.prototype, 'close');
  await assert.rejects(launch(services, { ...environment, MESSAGING_DATABASE: filename }), /no such column/);
  assert.equal(services.closed(), 1);
  assert.equal(close.mock.callCount(), 1);
});

test('IPv6 listener URL reaches the server and shutdown runs once', { timeout: 5000 }, async t => {
  const services = adapter();
  let server;
  try {
    server = await launch(services, { ...environment, HOST: '::1' });
  } catch (error) {
    if (error.code === 'EAFNOSUPPORT' || error.code === 'EADDRNOTAVAIL') {
      t.skip('IPv6 loopback is unavailable on this host');
      return;
    }
    throw error;
  }
  t.after(() => server.stop());
  assert.equal(server.url, `http://[::1]:${server.address.port}`);
  const response = await fetch(`${server.url}/health`, { signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });

  await Promise.all([server.stop(), server.stop()]);
  assert.equal(services.closed(), 1);
});

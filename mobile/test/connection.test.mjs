import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

// Use the real adapter and server. Replace only device APIs unavailable to Node.
const require = createRequire(new URL('../../server/package.json', import.meta.url));
const WebSocket = require('ws');
const storage = new Map();
const secureValues = new Map();
const localValues = new Map();
globalThis.testNativeApis = {
  storage: {
    getItem: async (key) => storage.get(key) ?? null,
    setItem: async (key, value) => storage.set(key, value),
    removeItem: async (key) => storage.delete(key),
    getAllKeys: async () => [...storage.keys()],
    multiGet: async (keys) => keys.map((key) => [key, storage.get(key) ?? null]),
  },
  appState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  secure: secureValues,
};
globalThis.requestAnimationFrame = (fn) => setImmediate(fn);
globalThis.localStorage = {
  getItem: (key) => localValues.get(key) ?? null,
  setItem: (key, value) => localValues.set(key, value),
};
globalThis.window = { nacl: require('../mobile/node_modules/tweetnacl') };

const shims = {
  'react-native': 'export const AppState = globalThis.testNativeApis.appState;',
  '@react-native-async-storage/async-storage': 'export default globalThis.testNativeApis.storage;',
  'expo-crypto': `import { createHash, webcrypto } from 'node:crypto';
    export { randomUUID } from 'node:crypto';
    export const CryptoDigestAlgorithm = { SHA256: 'sha256' };
    export const digestStringAsync = async (algorithm, text) => createHash(algorithm).update(text).digest('hex');
    export const getRandomValues = (bytes) => webcrypto.getRandomValues(bytes);`,
  'expo-secure-store': `const values = globalThis.testNativeApis.secure;
    export const getItemAsync = async (key) => values.get(key) ?? null;
    export const setItemAsync = async (key, value) => values.set(key, value);
    export const deleteItemAsync = async (key) => values.delete(key);`,
};
const sourceDirs = [new URL('../src/', import.meta.url).href, new URL('../../client/js/', import.meta.url).href];
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(shims, specifier)) {
      return { url: `data:text/javascript,${encodeURIComponent(shims[specifier])}`, shortCircuit: true };
    }
    const target = nextResolve(specifier, context);
    if (sourceDirs.some((dir) => target.url.startsWith(dir))) return { ...target, format: 'module' };
    return target;
  },
});

const { configure, api, normalizeServer } = await import('../src/api.js');
const { startConnection, stopConnection, sendText, sendVoice } = await import('../src/connection.js');
const { saveSecret, loadSecret } = await import('../src/secrets.js');
const { state, messagesOf, openConversation, clearAll } = await import('../src/store.js');
const { toCsv } = await import('../src/metrics.js');
const { conversationKey, open, seal } = await import('../src/crypto.js');
const { e2e: browserEncryption } = await import('../../client/js/e2e.js');
const { state: browserState } = await import('../../client/js/store.js');

async function until(check, description) {
  const deadline = Date.now() + 6000;
  while (!check() && Date.now() < deadline) await sleep(20);
  assert.ok(check(), description);
}

test('browser and native can both open each other’s encrypted Unicode messages', () => {
  const chatId = 'interop-chat';
  const secret = 'interop key や 🔐';
  const text = 'Round trip — こんにちは 👋';
  const key = conversationKey(chatId, secret);
  browserState.me = { id: 'web' };
  browserEncryption.setSecret(chatId, secret);
  const browserCiphertext = browserEncryption.encrypt(chatId, text);
  assert.deepEqual(open(browserCiphertext, key), { ok: true, text });
  assert.equal(open(browserCiphertext, conversationKey(chatId, 'wrong')).ok, false);
  assert.equal(open({ ...browserCiphertext, nonce: 'AAAA' }, key).ok, false);
  const nativeCiphertext = seal(text, key, new Uint8Array(24).fill(7));
  assert.deepEqual(browserEncryption.decrypt({ ...nativeCiphertext, messageId: 'interop-1', conversationId: chatId }), { ok: true, text });
});

test('native adapter interoperates with the real server and recovers a persisted outbox', { timeout: 20000 }, async (t) => {
  assert.equal(normalizeServer('127.0.0.1:3000/'), 'http://127.0.0.1:3000');
  assert.throws(() => normalizeServer('http://admin@127.0.0.1:3000'), /server address/);
  const temp = await mkdtemp(join(tmpdir(), 'lan-native-test-'));
  let server;
  t.after(async () => {
    stopConnection();
    await server?.stop();
    if (server) await rm(temp, { recursive: true, force: true });
  });
  process.env.HOST = '127.0.0.1';
  process.env.PORT = '0';
  process.env.HTTPS_PORT = 'off';
  process.env.TLS_CERT = '';
  process.env.TLS_KEY = '';
  process.env.DB_FILE = join(temp, 'native.sqlite');
  server = await require('./src/server.js').start();
  const origin = `http://127.0.0.1:${server.address.port}`;

  let socket;
  let denyOpen = false;
  let discardAck = false;
  globalThis.WebSocket = class extends WebSocket {
    constructor(url, protocols, options) {
      assert.equal(new URL(url).search, '', 'tokens stay out of URLs');
      super(denyOpen ? 'ws://127.0.0.1:1/ws' : url, protocols || undefined, options);
      this.on('error', () => {});
      socket = this;
    }

    emit(event, ...args) {
      if (discardAck && event === 'message' && JSON.parse(args[0]).type === 'ack') {
        discardAck = false;
        return true;
      }
      return super.emit(event, ...args);
    }

    send(text) {
      const frame = JSON.parse(text);
      if (frame.type === 'message') {
        assert.ok([...storage.keys()].some((key) => key.endsWith(`:${frame.payload.messageId}`)), 'write precedes dispatch');
      }
      return super.send(text);
    }
  };

  async function request(path, token, body) {
    const response = await fetch(`${origin}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && { 'Content-Type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    assert.equal(response.ok, true, JSON.stringify(data));
    return data;
  }

  configure({ server: origin, authToken: null });
  const alice = await api.register('nativealice', 'test-password', 'Alice');
  const register = (username) => request('/register', null, { username, password: 'test-password', displayName: username, client: 'native' });
  const bob = await register('nativebob');
  const charlie = await register('nativecharlie');
  configure({ authToken: alice.token });
  state.me = alice.user;
  const chat = await api.createGroup('Mobile group', [bob.user.id, charlie.user.id]);
  const historyPath = `/conversations/${chat.id}/messages`;
  await saveSecret(chat.id, 'demo shared key!');
  await startConnection();
  await until(() => state.connection === 'online', 'WebSocket bearer authenticated');
  const exactText = "\t Encrypted message 🔐 مرحبًا 'single' \"double\" {} | \\n \\t\nA second line\t ";
  await sendText(chat.id, exactText);
  await until(() => messagesOf(chat.id).some((m) => m.status === 'sent'), 'first ACK reaches native adapter');
  const [stored] = await request(historyPath, bob.token);
  assert.equal(stored.encrypted, true);
  assert.equal(stored.text.includes('Encrypted message'), false);
  assert.equal(open(stored, conversationKey(chat.id, await loadSecret(chat.id))).text, exactText);
  assert.match(toCsv(), /native-ws,group,true,/);

  discardAck = true;
  await sendVoice(chat.id, { base64: 'YXVkaW8=', mime: 'audio/mp4', durationMs: 500 });
  await until(() => !discardAck, 'test dropped one ACK after the real server committed');
  denyOpen = true;
  socket.terminate();
  await until(() => state.connection === 'offline', 'socket loss is detected');
  await sendText(chat.id, 'Queued while offline');
  assert.equal(state.outboxCount, 2);
  const missedId = 'native-test-message-offline';
  await request('/send', bob.token, { type: 'message', payload: {
    messageId: missedId, conversationId: chat.id, text: 'Sent while native was offline', sentAt: Date.now(),
    encrypted: false, nonce: null,
  } });
  // Keep the same session and cursor on the first reconnect. Verify recovery, then relaunch the adapter.
  denyOpen = false;
  await until(() => state.outboxCount === 0 && messagesOf(chat.id).some((m) => m.messageId === missedId), 'outbox and missed rows sync on reconnect');
  assert.equal(messagesOf(chat.id).length, 4);
  assert.equal((await request(historyPath, bob.token)).length, 4);
  assert.equal((await request(historyPath, bob.token)).filter((m) => m.kind === 'voice').length, 1);
  assert.equal(toCsv().trim().split('\n').length, 3, 'duplicate ACK does not pollute RTT samples');

  denyOpen = true;
  socket.terminate();
  await until(() => state.connection === 'offline', 'second disconnect observed');
  await sendText(chat.id, 'Saved across relaunch');
  stopConnection();
  clearAll();
  state.me = alice.user;
  denyOpen = false;
  await startConnection();
  await until(() => state.outboxCount === 0 && messagesOf(chat.id).length === 5, 'relaunch restores persisted queue and reconstructs history');
  openConversation(chat.id);
  await until(() => messagesOf(chat.id).find((m) => m.messageId === missedId)?.readBy.includes(alice.user.id), 'server confirms native read receipt');
  const history = await request(historyPath, bob.token);
  assert.deepEqual(history.find((m) => m.messageId === missedId).readBy, [alice.user.id]);

  const textLimit = 20_000;
  const sharedKey = conversationKey(chat.id, await loadSecret(chat.id));
  const boundaryTexts = [
    ['ASCII', 'a'.repeat(textLimit)],
    ['Arabic', 'م'.repeat(textLimit)],
    ['three-byte Unicode', '界'.repeat(textLimit)],
    ['supplementary Unicode', '🔐'.repeat(textLimit / 2)],
  ];
  for (const [label, text] of boundaryTexts) {
    await t.test(`encrypted ${label} persists at the 20,000-code-unit limit`, async () => {
      assert.equal(text.length, textLimit);
      const previousHistory = await request(historyPath, bob.token);
      await sendText(chat.id, text);
      await until(() => state.outboxCount === 0, 'server ACK clears the outbox');

      const currentHistory = await request(historyPath, bob.token);
      assert.equal(currentHistory.length, previousHistory.length + 1);
      const storedMessage = currentHistory.at(-1);
      const localMessage = messagesOf(chat.id).find((m) => m.messageId === storedMessage.messageId);
      assert.equal(localMessage?.status, 'sent');
      assert.equal(storedMessage.encrypted, true);
      assert.equal(storedMessage.text.length, 4 * Math.ceil((Buffer.byteLength(text) + 16) / 3));
      assert.deepEqual(open(storedMessage, sharedKey), { ok: true, text });
    });
  }

  await t.test('oversized plaintext stays out of history and the outbox with or without encryption', async () => {
    const previousLocalCount = messagesOf(chat.id).length;
    const previousHistory = await request(historyPath, bob.token);
    const oversizedText = 'a'.repeat(textLimit + 1);
    await assert.rejects(sendText(chat.id, oversizedText), /Message is too long/);
    await saveSecret(chat.id, null);
    await assert.rejects(sendText(chat.id, oversizedText), /Message is too long/);

    assert.equal(state.outboxCount, 0);
    assert.equal(messagesOf(chat.id).length, previousLocalCount);
    assert.equal((await request(historyPath, bob.token)).length, previousHistory.length);
  });
});

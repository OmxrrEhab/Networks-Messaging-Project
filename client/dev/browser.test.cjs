const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { chromium } = require('playwright-core');
const { start } = require('../../server/src/server.js');

const settings = (page) => page.getByRole('button', { name: 'Settings', exact: true });
const sender = (page) => page.getByRole('textbox', { name: 'Message', exact: true });
const bubble = (page, text) => page.locator('.bubble-row .text').getByText(text, { exact: true });
const online = (page, protocol) => page.locator('.status-bar[data-status="online"]').getByText(protocol).waitFor();

async function signIn(page, name, { register = false } = {}) {
  await page.goto('/');
  if (register) {
    await page.getByRole('button', { name: 'Register', exact: true }).click();
    await page.getByPlaceholder('Your name (shown to others)').fill(name);
  }
  await page.getByPlaceholder('Username').fill(name.toLowerCase());
  await page.getByPlaceholder('Password').fill('testing-only-74');
  await page.getByRole('button', { name: register ? 'Create account' : 'Log in' }).last().click();
  await online(page, 'WebSocket');
}

async function openChat(page, title) {
  await page.locator('.chat-row').filter({ has: page.getByText(title, { exact: true }) }).click();
  await sender(page).waitFor();
}

async function startPrivateChat(page, title) {
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await openChat(page, title);
}

async function send(page, text) {
  await sender(page).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

async function chooseProtocol(page, protocol) {
  await settings(page).click();
  await page.getByRole('combobox', { name: 'Messaging protocol' }).selectOption(protocol);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
}

async function setSecret(page, secret) {
  await page.getByRole('button', { name: 'Encryption settings' }).click();
  await page.getByPlaceholder('Shared secret').fill(secret);
  await page.getByRole('button', { name: /^(Turn on|Change secret)$/ }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
}

async function closeChat(page) {
  await page.getByRole('button', { name: 'Back to chats' }).click();
  await settings(page).waitFor();
}

async function setP2p(page, enabled) {
  await settings(page).click();
  await page.getByText('⚡ Peer-to-peer (private chats)', { exact: true }).click();
  assert.equal(await page.getByRole('switch', { name: 'Peer-to-peer' }).isChecked(), enabled);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
}

async function history(page, title) {
  return page.evaluate(async (chatTitle) => {
    const [conversations, users] = await Promise.all([
      fetch('/api/conversations').then((res) => res.json()),
      fetch('/api/users').then((res) => res.json()),
    ]);
    const other = users.find((user) => user.displayName === chatTitle);
    const chat = conversations.find((c) => c.type === 'group' ? c.name === chatTitle : c.members.includes(other?.id));
    return fetch('/api/conversations/' + encodeURIComponent(chat.id) + '/messages').then((res) => res.json());
  }, title);
}

async function measure(senderPage, recipientPage, label, samples) {
  const values = [];
  for (let i = -3; i < samples; i++) {
    // Equal-length payloads in both modes. The same runner clock observes
    // send dispatch and the matching recipient bubble.
    const text = label + ' sample ' + String(i + 3).padStart(3, '0');
    await sender(senderPage).fill(text);
    const started = performance.now();
    await senderPage.getByRole('button', { name: 'Send', exact: true }).evaluate((button) => button.click());
    await bubble(recipientPage, text).waitFor({ timeout: 8_000 });
    if (i >= 0) values.push(performance.now() - started);
  }
  values.sort((a, b) => a - b);
  return {
    samples,
    delivered: values.length,
    avgMs: values.reduce((sum, sample) => sum + sample, 0) / values.length,
    p95Ms: values[Math.ceil(samples * 0.95) - 1],
  };
}

test('live phone-width browser flow with WS, SSE, replay, groups, encryption, voice and P2P', { timeout: 150_000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'networks-browser-'));
  let server;
  let browser;
  t.after(async () => {
    await browser?.close();
    await server?.stop();
    await fs.rm(directory, { recursive: true, force: true });
  });
  Object.assign(process.env, { HOST: '127.0.0.1', PORT: '0', HTTPS_PORT: 'off', QUIET: '1', DB_FILE: path.join(directory, 'test.sqlite') });
  server = await start();
  const origin = 'http://127.0.0.1:' + server.address.port;
  browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  t.diagnostic('Chromium ' + browser.version());
  const pageErrors = [];
  async function newClient() {
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on('pageerror', (err) => pageErrors.push(err.message));
    return { page, context };
  }

  const { page: alice, context: aliceContext } = await newClient();
  const { page: bob, context: bobContext } = await newClient();
  const { page: charlie } = await newClient();
  await Promise.all([
    signIn(alice, 'Alice', { register: true }),
    signIn(bob, 'Bob', { register: true }),
    signIn(charlie, 'Charlie', { register: true }),
  ]);
  assert.ok((await aliceContext.cookies()).some((cookie) => cookie.httpOnly && cookie.sameSite === 'Strict'));
  await chooseProtocol(bob, 'sse');
  await online(bob, 'HTTP POST + SSE');
  await startPrivateChat(alice, 'Bob');
  await openChat(bob, 'Alice');
  await send(alice, 'browser WebSocket to SSE');
  await bubble(bob, 'browser WebSocket to SSE').waitFor();
  await send(bob, 'browser SSE to WebSocket');
  await bubble(alice, 'browser SSE to WebSocket').waitFor();
  await alice.locator('.bubble-row.mine').filter({ hasText: 'browser WebSocket to SSE' }).getByLabel('Read').waitFor();
  await closeChat(alice);
  await settings(alice).click();
  await alice.getByText('WebSocket connections', { exact: true }).waitFor();
  await alice.getByText('SSE connections', { exact: true }).waitFor();
  await alice.getByRole('button', { name: 'Back', exact: true }).click();
  await openChat(alice, 'Bob');

  await closeChat(bob);
  await bobContext.setOffline(true);
  await chooseProtocol(bob, 'ws');
  await openChat(bob, 'Alice');
  await send(bob, 'browser queued while disconnected');
  await bob.locator('#main').getByLabel('Waiting to send').waitFor();
  await send(alice, 'browser missed before reconnect');
  await alice.locator('.bubble-row.mine').filter({ hasText: 'browser missed before reconnect' }).getByLabel('Sent').waitFor();
  const release = Promise.withResolvers();
  const missedSnapshot = Promise.withResolvers();
  await bob.route((url) => url.pathname === '/api/messages/missed', async (route) => {
    const response = await route.fetch();
    missedSnapshot.resolve(response);
    await release.promise;
    await route.fulfill({ response });
  });
  try {
    await bobContext.setOffline(false);
    await online(bob, 'WebSocket');
    const snapshot = await Promise.race([missedSnapshot.promise, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Reconnect did not request missed messages')), 10_000);
      timer.unref();
    })]);
    assert.ok(snapshot.ok());
    assert.ok((await snapshot.json()).some((message) => message.text === 'browser missed before reconnect'));
    await send(alice, 'browser live message overtakes sync');
    await bubble(bob, 'browser live message overtakes sync').waitFor();
  } finally {
    release.resolve();
  }
  await bubble(bob, 'browser missed before reconnect').waitFor();
  await bubble(alice, 'browser queued while disconnected').waitFor();
  assert.equal(await bubble(bob, 'browser missed before reconnect').count(), 1);
  assert.equal(await bubble(bob, 'browser live message overtakes sync').count(), 1);
  await bob.unrouteAll({ behavior: 'wait' });

  await closeChat(alice);
  await closeChat(bob);
  await alice.getByRole('button', { name: 'New group', exact: true }).click();
  await alice.getByPlaceholder('Group name').fill('Evaluation Group');
  await alice.getByText('Bob', { exact: true }).click();
  await alice.getByText('Charlie', { exact: true }).click();
  await alice.getByRole('button', { name: 'Create group' }).click();
  await openChat(bob, 'Evaluation Group');
  await openChat(charlie, 'Evaluation Group');
  await Promise.all([
    setSecret(alice, 'group shared secret browser test'),
    setSecret(bob, 'a different group secret'),
    setSecret(charlie, 'group shared secret browser test'),
  ]);
  await send(alice, 'encrypted browser group message');
  await charlie.locator('.bubble-row .text').getByText('encrypted browser group message', { exact: true }).waitFor();
  await bob.getByText(/Cannot decrypt/).waitFor();
  const [encrypted] = await history(alice, 'Evaluation Group');
  assert.equal(encrypted.encrypted, true);
  assert.ok(encrypted.nonce && encrypted.text !== 'encrypted browser group message');
  await setSecret(bob, 'group shared secret browser test');
  await bubble(bob, 'encrypted browser group message').waitFor();

  await aliceContext.grantPermissions(['microphone'], { origin });
  await alice.getByRole('button', { name: 'Record voice message' }).click();
  await alice.getByText('Recording…').waitFor();
  await alice.locator('.rec-time').getByText('0:01', { exact: true }).waitFor();
  await alice.getByRole('button', { name: 'Send voice message' }).click();
  await bob.getByRole('button', { name: 'Play voice message' }).waitFor();
  await bob.getByRole('button', { name: 'Play voice message' }).click();
  await bob.getByRole('button', { name: 'Pause voice message' }).waitFor();

  await closeChat(alice);
  await closeChat(bob);
  await Promise.all([setP2p(alice, true), setP2p(bob, true)]);
  await Promise.all([openChat(alice, 'Bob'), openChat(bob, 'Alice')]);
  await Promise.all([alice.locator('.p2p-chip.open').waitFor(), bob.locator('.p2p-chip.open').waitFor()]);
  const directMessage = 'browser direct message stays on the connected peers';
  await send(alice, directMessage);
  await bubble(bob, directMessage).waitFor();
  await alice.locator('.bubble-row.mine').filter({ hasText: directMessage }).getByLabel('Read').waitFor();
  const stored = await history(alice, 'Bob');
  assert.ok(stored.every((message) => message.text !== directMessage));

  // Drop the next peer ACK after the receiving browser has stored its message.
  // The sender eventually retries over WS and the same recipient deduplicates.
  await bob.evaluate(() => {
    const sendFrame = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (frame) {
      if (typeof frame === 'string' && JSON.parse(frame).type === 'ack') {
        RTCDataChannel.prototype.send = sendFrame;
        return;
      }
      return sendFrame.call(this, frame);
    };
  });
  const fallbackMessage = 'browser direct ACK lost, fallback keeps one copy';
  await send(alice, fallbackMessage);
  await bubble(bob, fallbackMessage).waitFor();
  await alice.locator('.bubble-row.mine').filter({ hasText: fallbackMessage }).getByLabel('Read').waitFor();
  assert.equal(await bubble(bob, fallbackMessage).count(), 1);
  assert.equal((await history(alice, 'Bob')).filter((message) => message.text === fallbackMessage).length, 1);

  await bob.reload();
  await online(bob, 'WebSocket');
  await bob.getByRole('heading', { name: 'Alice', exact: true }).waitFor();
  await bubble(bob, directMessage).waitFor();

  const { page: secondBob } = await newClient();
  await signIn(secondBob, 'Bob');
  await openChat(secondBob, 'Alice');
  await bubble(secondBob, 'browser missed before reconnect').waitFor();
  assert.equal(await bubble(secondBob, directMessage).count(), 0);
  await closeChat(secondBob);
  await settings(secondBob).click();
  await secondBob.getByRole('button', { name: 'Log out' }).click();
  await secondBob.getByPlaceholder('Username').waitFor();
  await online(bob, 'WebSocket');

  // Leave all six benchmark clients connected for the entire comparison.
  // Each variant gets its own initially empty, private chat.
  const samples = Number(process.env.BROWSER_COMPARE_SAMPLES || 10);
  assert.ok(Number.isInteger(samples) && samples > 0 && samples <= 100, 'Use 1–100 samples');
  const sixClients = await Promise.all(['A', 'B', 'C', 'D', 'E', 'F'].map(async (suffix) => {
    const name = 'Bench' + suffix;
    const { page } = await newClient();
    await signIn(page, name, { register: true });
    return { name, page };
  }));
  const pairs = [sixClients.slice(0, 2), sixClients.slice(2, 4), sixClients.slice(4, 6)];
  await Promise.all(pairs.map(async ([left, right], index) => {
    if (index === 1) await Promise.all([setP2p(left.page, true), setP2p(right.page, true)]);
    await startPrivateChat(left.page, right.name);
    await openChat(right.page, left.name);
    if (index === 1) await Promise.all([left.page, right.page].map((page) => page.locator('.p2p-chip.open').waitFor()));
    if (index === 2) await Promise.all([left.page, right.page].map((page) => setSecret(page, 'benchmark shared secret')));
    assert.deepEqual(await history(left.page, right.name), []);
  }));
  const measurements = [];
  for (const [index, [left, right]] of pairs.entries()) {
    const label = ['Relay', 'Peers', 'Crypt'][index];
    measurements.push(await measure(left.page, right.page, label, samples));
    const records = await history(left.page, right.name);
    if (index === 1) assert.deepEqual(records, []);
    else {
      assert.equal(records.length, samples + 3);
      assert.ok(records.every((record) => record.encrypted === (index === 2)));
    }
  }
  const [relayed, direct, encryptedRelay] = measurements;
  t.diagnostic(JSON.stringify({
    relayed, direct, encryptedRelay, warmups: 3,
    timing: 'runner before click dispatch to recipient browser bubble visible, independent empty chats',
  }));
  assert.deepEqual(pageErrors, []);
});

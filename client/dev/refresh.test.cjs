const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');

const { chromium, devices, webkit } = require('playwright-core');
const { start } = require('../../server/src/server.js');

const engine = process.env.BROWSER_ENGINE || 'chromium';
const viewportProfiles = {
  desktop: { viewport: { width: 1280, height: 900 } },
  iPhone: { ...devices['iPhone 15'] },
};
const protocolLabels = { ws: 'WebSocket', sse: 'HTTP POST + SSE' };
const password = 'refresh-regression-only';
const chatInput = (page) => page.getByRole('textbox', { name: 'Message', exact: true });
const chatRow = (page, name) => page.locator('.chat-row').filter({ has: page.getByText(name, { exact: true }) });
const bubble = (page, text) => page.locator('.bubble-row .text').getByText(text, { exact: true });
const online = (page, protocol, timeout = 10_000) => page.locator('.status-bar[data-status="online"]')
  .getByText(protocolLabels[protocol], { exact: false }).waitFor({ timeout });

let directory;
let server;
let database;
let browser;
let baseURL;

before(async (t) => {
  assert.ok(engine === 'chromium' || engine === 'webkit', 'Use chromium or webkit for BROWSER_ENGINE');
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'networks-refresh-'));
  database = path.join(directory, 'refresh.sqlite');
  Object.assign(process.env, { HOST: '127.0.0.1', PORT: '0', HTTPS_PORT: 'off', DB_FILE: database });
  server = await start();
  baseURL = 'http://127.0.0.1:' + server.address.port;
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || undefined,
  });
  t.diagnostic(`${engine} ${browser.version()}`);
});

after(async () => {
  try {
    await browser?.close();
    await server?.stop();
  } finally {
    if (directory) await fs.rm(directory, { recursive: true, force: true });
  }
});

async function request(route, { body, token, status = 200 } = {}) {
  const response = await fetch(baseURL + '/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: 'Bearer ' + token }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, status, route + ' response status');
  return response.json();
}

const register = (username, displayName) => request('register', {
  body: { username, password, displayName }, status: 201,
});
const privateChat = (actor, recipient) => request('conversations/private', {
  body: { userId: recipient.user.id }, token: actor.token,
});
const send = (actor, conversationId, text) => request('send', {
  body: { type: 'message', payload: { messageId: randomUUID(), conversationId, text, sentAt: Date.now() } },
  token: actor.token,
});

async function newClient(t, profile) {
  const context = await browser.newContext({ baseURL, ...viewportProfiles[profile] });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  return { context, page };
}

async function signIn(page, name) {
  await page.goto('/');
  await page.getByPlaceholder('Username').fill(name);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).last().click();
  await online(page, 'ws');
}

async function selectSse(page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('combobox', { name: 'Messaging protocol' }).selectOption('sse');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await online(page, 'sse');
}

async function openChat(page, name) {
  await chatRow(page, name).click();
  await page.getByRole('heading', { name, exact: true }).waitFor();
  await chatInput(page).waitFor();
}

async function expectList(page, name, listedChat) {
  await page.locator('.me-name').getByText('as ' + name, { exact: true }).waitFor();
  await chatRow(page, listedChat).waitFor();
  assert.equal(await chatInput(page).count(), 0, 'Chat list is shown without an open composer');
}

async function openTransportWhileDirectoryIsBlocked(page, protocol) {
  const unblockDirectory = Promise.withResolvers();
  const holdDirectory = async (route) => {
    await unblockDirectory.promise;
    await route.continue();
  };
  await page.route('**/api/users', holdDirectory);
  const directoryRequested = page.waitForRequest('**/api/users');
  const synced = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/messages/missed' && response.ok());
  // An early assertion failure is already reported below. The timeout on this
  // waiter must remain handled after the page is closed in that case.
  void directoryRequested.catch(() => {});
  void synced.catch(() => {});
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await directoryRequested;
    await online(page, protocol, 3_000);
  } finally {
    unblockDirectory.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
  await (await synced).finished();
}

for (const profile of Object.keys(viewportProfiles)) {
  for (const protocol of Object.keys(protocolLabels)) {
    test(`${engine} ${profile} ${protocol} reconnects on list refresh and restores a chat on refresh`, { timeout: 45_000 }, async (t) => {
      const suffix = profile.toLowerCase() + protocol;
      const [owner, partner] = await Promise.all([
        register('owner' + suffix, 'Viewer ' + suffix),
        register('peer' + suffix, 'Contact ' + suffix),
      ]);
      const conversation = await privateChat(partner, owner);
      const { context, page } = await newClient(t, profile);
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      await signIn(page, owner.user.username);
      if (protocol === 'sse') await selectSse(page);
      await expectList(page, owner.user.displayName, partner.user.displayName);

      const session = (await context.cookies()).find((cookie) => cookie.httpOnly);
      assert.ok(session, 'A browser session cookie was issued');
      await openTransportWhileDirectoryIsBlocked(page, protocol);
      assert.ok((await context.cookies()).some((cookie) => cookie.name === session.name && cookie.value === session.value),
        'Refreshing keeps the same authenticated session');
      await expectList(page, owner.user.displayName, partner.user.displayName);

      const listMessage = 'Live message while the chat list remains open';
      await send(partner, conversation.id, listMessage);
      const row = chatRow(page, partner.user.displayName);
      await row.getByText(listMessage, { exact: true }).waitFor();
      await row.locator('.badge').getByText('1', { exact: true }).waitFor();
      assert.equal(await chatInput(page).count(), 0, 'Receiving a message does not navigate away from the list');

      const history = Array.from({ length: 32 }, (_, index) => `History entry ${index + 1}`);
      for (const message of history) await send(partner, conversation.id, message);
      await openChat(page, partner.user.displayName);
      await bubble(page, history.at(-1)).waitFor();
      const scroller = page.getByRole('log');
      const scrollTop = await scroller.evaluate(async (element) => {
        element.scrollTop = Math.floor((element.scrollHeight - element.clientHeight) / 3);
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return element.scrollTop;
      });
      assert.ok(scrollTop > 100, 'Fixture history lets the user scroll away from the end');

      await page.reload();
      await online(page, protocol);
      await page.getByRole('heading', { name: partner.user.displayName, exact: true }).waitFor();
      await chatInput(page).waitFor();
      await bubble(page, history.at(-1)).waitFor();
      assert.deepEqual(await page.locator('.bubble-row .text').allTextContents(), [listMessage, ...history]);
      await page.waitForFunction((expected) =>
        Math.abs(document.querySelector('.messages').scrollTop - expected) <= 3, scrollTop);

      const newMessage = 'New message after restoring the conversation';
      await send(partner, conversation.id, newMessage);
      await bubble(page, newMessage).waitFor();
      assert.equal(await bubble(page, newMessage).count(), 1);
      await chatInput(page).fill('Reply after refreshing');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.locator('.bubble-row.mine').filter({ hasText: 'Reply after refreshing' }).getByLabel('Sent').waitFor();
      await page.reload();
      await online(page, protocol);
      await bubble(page, 'Reply after refreshing').waitFor();
      await page.waitForFunction(() => {
        const list = document.querySelector('.messages');
        return list.scrollHeight - list.clientHeight - list.scrollTop <= 3;
      });
      await page.goBack();
      await expectList(page, owner.user.displayName, partner.user.displayName);
      await page.reload();
      await online(page, protocol);
      await expectList(page, owner.user.displayName, partner.user.displayName);
      assert.deepEqual(pageErrors, []);
    });
  }
}

for (const protocol of Object.keys(protocolLabels)) {
  test(`${engine} iPhone ${protocol} updates the chat list while animation frames are paused`, { timeout: 20_000 }, async (t) => {
    const [owner, partner] = await Promise.all([
      register('pausedowner' + protocol, 'Paused Viewer ' + protocol),
      register('pausedpeer' + protocol, 'Paused Contact ' + protocol),
    ]);
    const conversation = await privateChat(partner, owner);
    const { page } = await newClient(t, 'iPhone');
    await signIn(page, owner.user.username);
    if (protocol === 'sse') await selectSse(page);

    // Safari can defer rendering callbacks during reload. Pause application
    // rAF callbacks while allowing transport events and ordinary timers.
    await page.addInitScript(() => { window.requestAnimationFrame = () => 1; });
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === '/api/messages/missed' && response.ok()),
      page.reload({ waitUntil: 'domcontentloaded' }),
    ]);
    await page.waitForFunction((label) =>
      document.querySelector('.status-bar[data-status="online"]')?.textContent.includes(label), protocolLabels[protocol],
    { polling: 50, timeout: 3_000 });
    await expectList(page, owner.user.displayName, partner.user.displayName);

    const text = 'Live message while animation frames are paused';
    await send(partner, conversation.id, text);
    await page.waitForFunction((expected) =>
      Array.from(document.querySelectorAll('.row-preview')).some((preview) => preview.textContent === expected), text,
    { polling: 50, timeout: 3_000 });
    assert.equal(await chatInput(page).count(), 0);
  });
}

test(`${engine} refresh scopes chat restoration to the signed-in account and falls back when access changes`, { timeout: 45_000 }, async (t) => {
  const [owner, partner, other] = await Promise.all([
    register('scopeowner', 'Scope Owner'),
    register('scopepeer', 'Shared Chat Contact'),
    register('scopeother', 'Still Available'),
  ]);
  const shared = await privateChat(owner, partner);
  const available = await privateChat(owner, other);
  const { context, page } = await newClient(t, 'iPhone');
  await signIn(page, owner.user.username);
  await openChat(page, partner.user.displayName);

  // Mimic another tab changing the browser's authenticated account while
  // leaving this tab's original navigation entry in place. Both can see the
  // same conversation, so checking only its membership would be insufficient.
  const signInAs = async (account) => {
    const result = await context.request.post('/api/login', {
      data: { username: account.user.username, password, client: 'browser' },
    });
    assert.equal(result.status(), 200);
  };
  await signInAs(partner);
  await page.reload();
  await online(page, 'ws');
  await expectList(page, partner.user.displayName, owner.user.displayName);

  await signInAs(owner);
  await page.reload();
  await online(page, 'ws');
  await openChat(page, partner.user.displayName);
  // Group membership/deletion has no public route. Edit only this test's
  // disposable database to create a previously accessible conversation.
  const db = new DatabaseSync(database);
  try {
    db.prepare('DELETE FROM members WHERE conversation_id = ? AND user_id = ?').run(shared.id, owner.user.id);
  } finally {
    db.close();
  }
  const inaccessible = await context.request.get('/api/conversations/' + shared.id + '/messages');
  assert.equal(inaccessible.status(), 403);
  await page.reload();
  await online(page, 'ws');
  await expectList(page, owner.user.displayName, other.user.displayName);
  assert.equal(await chatRow(page, partner.user.displayName).count(), 0, 'The inaccessible chat is absent');

  // Delete the other chat after the directory has accepted the saved entry
  // but before the history request reaches the server.
  const historyUrl = '**/api/conversations/' + available.id + '/messages';
  await Promise.all([page.waitForResponse(historyUrl), openChat(page, other.user.displayName)]);
  await page.route(historyUrl, async (route) => {
    const disposable = new DatabaseSync(database);
    try {
      disposable.prepare('DELETE FROM members WHERE conversation_id = ?').run(available.id);
      disposable.prepare('DELETE FROM conversations WHERE id = ?').run(available.id);
    } finally {
      disposable.close();
    }
    await route.continue();
  }, { times: 1 });
  const historyDenied = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/' + available.id + '/messages') && response.status() === 403);
  await page.reload();
  await historyDenied;
  await online(page, 'ws');
  await page.getByText(/No chats yet/).waitFor();
  assert.equal(await chatInput(page).count(), 0);
});


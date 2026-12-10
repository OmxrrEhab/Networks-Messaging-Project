const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');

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

async function instrumentWebSockets(page) {
  await page.addInitScript(() => {
    const BrowserWebSocket = window.WebSocket;
    const readReadyState = Object.getOwnPropertyDescriptor(BrowserWebSocket.prototype, 'readyState').get;
    const controls = { sockets: [], online: true, visibility: 'visible', holdNext: false, hangFreshSockets: false, elapsedWhileSuspended: 0 };
    window.wsTest = controls;
    Object.defineProperty(navigator, 'onLine', { get: () => controls.online });
    Object.defineProperty(document, 'visibilityState', { get: () => controls.visibility });
    Object.defineProperty(document, 'hidden', { get: () => controls.visibility === 'hidden' });
    const now = Date.now;
    Date.now = () => now() + controls.elapsedWhileSuspended;
    window.WebSocket = new Proxy(BrowserWebSocket, {
      construct(target, args) {
        if (controls.hangFreshSockets) {
          // Safari can stall before issuing an upgrade. The rest of the page
          // keeps using the real HTTP service while these sockets stay silent.
          const socket = new EventTarget();
          socket.readyState = BrowserWebSocket.CONNECTING;
          socket.close = () => { socket.readyState = BrowserWebSocket.CLOSED; };
          controls.sockets.push({ socket, startedAt: performance.now(), hanging: true });
          return socket;
        }
        const socket = new target(...args);
        const record = {
          socket, startedAt: performance.now(), held: controls.holdNext,
          ignoreIncoming: false, ignoreOutgoing: false, ignoreClose: false, pings: 0,
        };
        controls.holdNext = false;
        controls.sockets.push(record);
        // The real server stays connected while the browser application sees a
        // silent handshaking socket or an OPEN socket with no application data.
        Object.defineProperty(socket, 'readyState', {
          get: () => record.held ? BrowserWebSocket.CONNECTING : readReadyState.call(socket),
        });
        socket.addEventListener('open', (event) => {
          if (record.held) event.stopImmediatePropagation();
        });
        socket.addEventListener('message', (event) => {
          if (record.held || record.ignoreIncoming) event.stopImmediatePropagation();
        });
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          if (typeof data === 'string' && JSON.parse(data).type === 'ping') record.pings++;
          if (!record.ignoreOutgoing) send(data);
        };
        const close = socket.close.bind(socket);
        socket.close = (...args) => {
          record.held = false;
          if (!record.ignoreClose) close(...args);
        };
        return socket;
      },
    });
  });
}

async function recoveryClient(t, suffix) {
  const [owner, partner] = await Promise.all([
    register('wsowner' + suffix, 'Recovery Owner ' + suffix),
    register('wspeer' + suffix, 'Recovery Contact ' + suffix),
  ]);
  const conversation = await privateChat(partner, owner);
  const { page } = await newClient(t, 'iPhone');
  await instrumentWebSockets(page);
  await signIn(page, owner.user.username);
  await expectList(page, owner.user.displayName, partner.user.displayName);
  return { page, owner, partner, conversation };
}

const attempts = (page) => page.evaluate(() => window.wsTest.sockets.map(({ startedAt }) => startedAt));
const setNetwork = (page, enabled) => page.evaluate((enabled) => {
  window.wsTest.online = enabled;
  window.dispatchEvent(new Event(enabled ? 'online' : 'offline'));
}, enabled);
const clickSend = async (page, text) => {
  await chatInput(page).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
};

async function expectServerConnections(page, wsCount, sseCount = 0) {
  await page.waitForFunction(async ({ wsCount, sseCount }) => {
    const response = await fetch('/api/stats');
    const { activeConnections } = await response.json();
    return activeConnections?.ws === wsCount && activeConnections?.sse === sseCount;
  }, { wsCount, sseCount }, { polling: 100, timeout: 5_000 });
}

for (const view of ['conversation', 'list']) {
  test(`${engine} WebSocket recovery on Wi-Fi return keeps the ${view} open`, { timeout: 25_000 }, async (t) => {
    const { page, owner, partner, conversation } = await recoveryClient(t, view);
    if (view === 'conversation') await openChat(page, partner.user.displayName);
    const before = (await attempts(page)).length;

    // Suppress delivery without a close event. If a send reached the server
    // just before the outage, retrying must preserve the original message ID.
    await page.evaluate(() => {
      window.wsTest.sockets.at(-1).ignoreIncoming = true;
    });
    const unacknowledged = 'Accepted before its acknowledgment could arrive';
    if (view === 'conversation') {
      await clickSend(page, unacknowledged);
      await page.locator('.status-bar').getByText(/1 message waiting to send/).waitFor();
      await page.waitForFunction(async ({ id, text }) => {
        const response = await fetch(`/api/conversations/${id}/messages`);
        const history = await response.json();
        return history.some((message) => message.text === text);
      }, { id: conversation.id, text: unacknowledged }, { polling: 100 });
    }
    await setNetwork(page, false);
    await page.locator('.status-bar[data-status="offline"]').waitFor({ timeout: 3_000 });
    for (const text of ['First missed message', 'Second missed message']) await send(partner, conversation.id, text);
    if (view === 'conversation') {
      await clickSend(page, 'Queued while disconnected');
      await page.locator('.status-bar').getByText(/2 messages waiting to send/).waitFor();
      assert.equal(await bubble(page, 'First missed message').count(), 0);
    }

    const resumedAt = performance.now();
    if (view === 'list') {
      // No online event reached the suspended app. The next check reads the
      // browser's current network state and still replaces the socket.
      await page.evaluate(() => { window.wsTest.online = true; });
    } else {
      await setNetwork(page, true);
    }
    await online(page, 'ws', 3_000);
    t.diagnostic(`Online after the simulated network return in ${Math.round(performance.now() - resumedAt)} ms`);
    assert.equal((await attempts(page)).length, before + 1);
    if (view === 'conversation') {
      await page.getByRole('heading', { name: partner.user.displayName }).waitFor();
      await bubble(page, 'Second missed message').waitFor();
      await page.locator('.bubble-row.mine').filter({ hasText: 'Queued while disconnected' }).getByLabel('Sent').waitFor();
      assert.deepEqual(await page.locator('.bubble-row .text').allTextContents(), [
        unacknowledged, 'First missed message', 'Second missed message', 'Queued while disconnected',
      ]);
      const history = await request(`conversations/${conversation.id}/messages`, { token: owner.token });
      assert.equal(history.filter(({ text }) => text === unacknowledged).length, 1);
      assert.equal(history.filter(({ text }) => text === 'Queued while disconnected').length, 1);
    } else {
      await expectList(page, owner.user.displayName, partner.user.displayName);
      await chatRow(page, partner.user.displayName).getByText('Second missed message', { exact: true }).waitFor();
    }
    await expectServerConnections(page, 1);
  });
}

test(`${engine} WebSocket recovery on foreground replaces a stale OPEN socket once`, { timeout: 35_000 }, async (t) => {
  const { page, partner, conversation } = await recoveryClient(t, 'foreground');
  await openChat(page, partner.user.displayName);
  for (const event of ['visibilitychange', 'pageshow', 'focus', 'online']) {
    const before = (await attempts(page)).length;
    await page.evaluate((event) => {
      const { sockets } = window.wsTest;
      const current = sockets.at(-1);
      current.ignoreIncoming = true;
      current.ignoreOutgoing = true;
      // On this restoration, the close also fails to reach the server. The
      // replacement has to retire the previous socket using the same tab ID.
      current.ignoreClose = event === 'pageshow';
      // An online-only signal models a radio-path change the browser did not
      // report as offline. Leave its online property true in that case.
      if (event !== 'online') {
        window.wsTest.visibility = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
      }
    }, event);
    const missed = 'Missed before ' + event;
    await send(partner, conversation.id, missed);
    assert.equal(await bubble(page, missed).count(), 0);

    const resumedAt = performance.now();
    await page.evaluate((event) => {
      window.wsTest.visibility = 'visible';
      window.wsTest.online = true;
      if (event === 'visibilitychange') document.dispatchEvent(new Event(event));
      else if (event === 'pageshow') window.dispatchEvent(new PageTransitionEvent(event, { persisted: true }));
      else window.dispatchEvent(new Event(event));
    }, event);
    await page.locator('.status-bar[data-status="connecting"]').waitFor({ timeout: 2_000 });
    await page.evaluate(() => {
      // iOS can emit several resume signals while the same attempt is in flight.
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await page.waitForFunction((before) => window.wsTest.sockets.length > before, before, { timeout: 3_000 });
    await online(page, 'ws', 3_000);
    t.diagnostic(`Online after simulated ${event} in ${Math.round(performance.now() - resumedAt)} ms`);
    assert.equal((await attempts(page)).length, before + 1);
    await bubble(page, missed).waitFor();
    assert.equal(await bubble(page, missed).count(), 1);
    await expectServerConnections(page, 1);
  }
  const before = (await attempts(page)).length;
  const earlierPings = await page.evaluate(() => {
    const pings = window.wsTest.sockets.at(-1).pings;
    window.wsTest.visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    window.wsTest.visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    return pings;
  });
  await page.waitForFunction((pings) => window.wsTest.sockets.at(-1).pings > pings, earlierPings);
  await online(page, 'ws', 3_000);
  assert.equal((await attempts(page)).length, before, 'A healthy foreground socket is reused');
});

test(`${engine} WebSocket recovery after an extended clock gap works without a lifecycle event`, { timeout: 20_000 }, async (t) => {
  const { page, partner, conversation } = await recoveryClient(t, 'clockgap');
  await openChat(page, partner.user.displayName);
  const before = (await attempts(page)).length;
  await page.evaluate(() => {
    window.wsTest.sockets.at(-1).ignoreIncoming = true;
    window.wsTest.sockets.at(-1).ignoreOutgoing = true;
    window.wsTest.visibility = 'hidden';
  });
  const text = 'Missed during a simulated phone lock';
  await send(partner, conversation.id, text);
  assert.equal(await bubble(page, text).count(), 0);
  // The first JavaScript check after a suspended event loop sees an elapsed
  // wall-clock gap even if the browser supplies no visible lifecycle event.
  await page.evaluate(() => {
    window.wsTest.elapsedWhileSuspended = 60_000;
    window.wsTest.visibility = 'visible';
  });
  await page.waitForFunction((before) => window.wsTest.sockets.length > before, before, { timeout: 3_000 });
  await online(page, 'ws', 3_000);
  assert.equal((await attempts(page)).length, before + 1);
  await bubble(page, text).waitFor();
  await expectServerConnections(page, 1);
});

test(`${engine} WebSocket recovery bounds a stalled handshake and ignores callbacks from its retired socket`, { timeout: 25_000 }, async (t) => {
  const { page, owner, partner } = await recoveryClient(t, 'handshake');
  const before = (await attempts(page)).length;
  await setNetwork(page, false);
  await page.locator('.status-bar[data-status="offline"]').waitFor({ timeout: 3_000 });
  await page.evaluate(() => { window.wsTest.holdNext = true; });
  await setNetwork(page, true);
  await page.locator('.status-bar[data-status="connecting"]').waitFor({ timeout: 3_000 });
  assert.equal((await attempts(page)).length, before + 1);
  await online(page, 'ws', 12_000);
  assert.equal((await attempts(page)).length, before + 2);
  await page.evaluate((before) => {
    window.wsTest.sockets[before].socket.dispatchEvent(new CloseEvent('close', { code: 4001 }));
  }, before);
  await expectList(page, owner.user.displayName, partner.user.displayName);
  await online(page, 'ws');
  await expectServerConnections(page, 1);
});

test(`${engine} WebSocket recovery remains single after repeated interruptions and stops on protocol switch`, { timeout: 25_000 }, async (t) => {
  const { page, owner, partner } = await recoveryClient(t, 'switch');
  const before = (await attempts(page)).length;
  for (let i = 0; i < 3; i++) {
    await setNetwork(page, false);
    await page.locator('.status-bar[data-status="offline"]').waitFor({ timeout: 3_000 });
    await setNetwork(page, true);
    await online(page, 'ws', 3_000);
    assert.equal((await attempts(page)).length, before + i + 1);
  }

  await setNetwork(page, false);
  await page.evaluate(() => { window.wsTest.holdNext = true; });
  await setNetwork(page, true);
  await page.locator('.status-bar[data-status="connecting"]').waitFor({ timeout: 3_000 });
  await selectSse(page);
  await expectServerConnections(page, 0, 1);
  // Wait out the retired handshake's watchdog and its first retry slot.
  await delay(5_000);
  assert.equal((await attempts(page)).length, before + 4);
  await expectList(page, owner.user.displayName, partner.user.displayName);
  await online(page, 'sse');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('combobox', { name: 'Messaging protocol' }).selectOption('ws');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await online(page, 'ws', 3_000);
  assert.equal((await attempts(page)).length, before + 5);
  await expectServerConnections(page, 1);
});

test(`${engine} restores chat over authenticated SSE when WebSocket stays stuck, then returns to WebSocket`, { timeout: 45_000 }, async (t) => {
  const { page, owner, partner, conversation } = await recoveryClient(t, 'fallback');
  await openChat(page, partner.user.displayName);
  const before = (await attempts(page)).length;
  const documentStarted = await page.evaluate(() => {
    localStorage.setItem('chat_protocol', 'ws');
    window.wsTest.sockets.at(-1).ignoreIncoming = true;
    return performance.timeOrigin;
  });
  const context = page.context();
  const session = (await context.cookies()).find((cookie) => cookie.httpOnly);
  assert.ok(session, 'The original browser session is authenticated');
  const accepted = 'Accepted once before the outage';
  await clickSend(page, accepted);
  await page.locator('.status-bar').getByText(/1 message waiting to send/).waitFor();
  await page.waitForFunction(async ({ id, text }) => {
    const response = await fetch(`/api/conversations/${id}/messages`);
    return (await response.json()).some((message) => message.text === text);
  }, { id: conversation.id, text: accepted }, { polling: 100 });

  await setNetwork(page, false);
  await page.locator('.status-bar[data-status="offline"]').waitFor({ timeout: 3_000 });
  const missed = 'Missed while WebSocket was unavailable';
  const queued = 'Queued for automatic fallback';
  await send(partner, conversation.id, missed);
  await clickSend(page, queued);
  await page.locator('.status-bar').getByText(/2 messages waiting to send/).waitFor();
  assert.equal(await bubble(page, missed).count(), 0);

  const fallbackRequested = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route((url) => url.pathname === '/sse', async (route) => {
    fallbackRequested.resolve(true);
    await release.promise;
    await route.continue();
  });
  try {
    await page.evaluate(() => { window.wsTest.hangFreshSockets = true; });
    await setNetwork(page, true);
    const requested = await Promise.race([fallbackRequested.promise, delay(15_000, false, { ref: false })]);
    assert.ok(requested, 'Repeated stalled upgrades start an SSE candidate');
    assert.ok((await attempts(page)).length >= before + 2);
    assert.notEqual(await page.locator('.status-bar').getAttribute('data-status'), 'online',
      'A pending candidate cannot appear online');
    await expectServerConnections(page, 0);
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }

  const alternate = page.locator('.status-bar[data-status="online"]').getByText('HTTP POST + SSE (WebSocket retrying)', { exact: false });
  await alternate.waitFor({ timeout: 5_000 });
  await expectServerConnections(page, 0, 1);
  await page.getByRole('heading', { name: partner.user.displayName }).waitFor();
  await bubble(page, missed).waitFor();
  await page.locator('.bubble-row.mine').filter({ hasText: queued }).getByLabel('Sent').waitFor();
  const sseMessage = 'Received live during the SSE fallback';
  await send(partner, conversation.id, sseMessage);
  await bubble(page, sseMessage).waitFor();

  await page.waitForFunction((count) => window.wsTest.sockets.length >= count, before + 3, { timeout: 5_000 });
  await alternate.waitFor({ timeout: 3_000 });
  assert.equal(await page.evaluate(() => window.wsTest.sockets.filter(
    ({ socket, hanging }) => hanging && socket.readyState === WebSocket.CONNECTING).length), 1);
  await page.evaluate(() => { window.wsTest.hangFreshSockets = false; });
  await online(page, 'ws', 12_000);
  await expectServerConnections(page, 1);
  const resumed = 'Received live after WebSocket recovered';
  await send(partner, conversation.id, resumed);
  await bubble(page, resumed).waitFor();

  const expected = [accepted, missed, queued, sseMessage, resumed];
  assert.deepEqual(await page.locator('.bubble-row .text').allTextContents(), expected);
  const persisted = await request(`conversations/${conversation.id}/messages`, { token: owner.token });
  assert.deepEqual(persisted.map(({ text }) => text), expected);
  assert.equal(await page.evaluate(() => performance.timeOrigin), documentStarted);
  assert.equal(await page.evaluate(() => localStorage.getItem('chat_protocol')), 'ws');
  assert.ok((await context.cookies()).some((cookie) => cookie.name === session.name && cookie.value === session.value));
});

test(`${engine} explicitly selecting SSE stops the WebSocket retry during active fallback`, { timeout: 30_000 }, async (t) => {
  const { page, owner, partner } = await recoveryClient(t, 'fallswitch');
  await setNetwork(page, false);
  await page.evaluate(() => { window.wsTest.hangFreshSockets = true; });
  await setNetwork(page, true);
  const connection = page.locator('.status-bar[data-status="online"]');
  await connection.getByText('HTTP POST + SSE (WebSocket retrying)', { exact: false }).waitFor({ timeout: 15_000 });
  await expectServerConnections(page, 0, 1);

  await selectSse(page);
  await connection.getByText('· HTTP POST + SSE', { exact: true }).waitFor();
  const before = (await attempts(page)).length;
  // The previous attempt or its next timer would fire during this window.
  await delay(6_000);
  assert.equal((await attempts(page)).length, before);
  assert.ok(await page.evaluate(() => window.wsTest.sockets.every(
    ({ socket }) => socket.readyState === WebSocket.CLOSED)));
  assert.equal(await page.evaluate(() => localStorage.getItem('chat_protocol')), 'sse');
  await expectList(page, owner.user.displayName, partner.user.displayName);
  await expectServerConnections(page, 0, 1);

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await page.getByPlaceholder('Username').waitFor();
  const stats = await request('stats', { token: owner.token });
  assert.deepEqual(stats.activeConnections, { total: 0, ws: 0, sse: 0 });
});

test(`${engine} WebSocket recovery replaces a stalled replay and flushes the outbox promptly`, { timeout: 25_000 }, async (t) => {
  const { page, partner, conversation } = await recoveryClient(t, 'replay');
  await openChat(page, partner.user.displayName);
  await setNetwork(page, false);
  await page.locator('.status-bar[data-status="offline"]').waitFor({ timeout: 3_000 });
  const first = 'Missed before the first reconnect';
  const queued = 'Queued before the first reconnect';
  const second = 'Missed before the second reconnect';
  await send(partner, conversation.id, first);
  await clickSend(page, queued);
  const firstSnapshot = Promise.withResolvers();
  const release = Promise.withResolvers();
  let blocked = false;
  void firstSnapshot.promise.catch(() => {});
  await page.route((url) => url.pathname === '/api/messages/missed', async (route) => {
    if (blocked) return route.continue();
    blocked = true;
    try {
      const response = await route.fetch();
      firstSnapshot.resolve(await response.json());
      await release.promise;
      await route.fulfill({ response });
    } catch (error) {
      // The second recovery may abort this captured browser request.
      firstSnapshot.reject(error);
    }
  });
  try {
    await setNetwork(page, true);
    await online(page, 'ws', 3_000);
    const snapshot = await Promise.race([
      firstSnapshot.promise,
      delay(3_000, null, { ref: false }),
    ]);
    assert.ok(snapshot?.some(({ text }) => text === first), 'The first replay holds an actual snapshot');
    await page.locator('.bubble-row.mine').filter({ hasText: queued }).getByLabel('Sent').waitFor({ timeout: 3_000 });
    assert.equal(await bubble(page, first).count(), 0, 'The queue sent while the first replay was held');

    await setNetwork(page, false);
    await send(partner, conversation.id, second);
    await setNetwork(page, true);
    await online(page, 'ws', 3_000);
    await bubble(page, second).waitFor({ timeout: 3_000 });
    assert.deepEqual(await page.locator('.bubble-row .text').allTextContents(), [first, queued, second]);
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
  await expectServerConnections(page, 1);
});

test(`${engine} WebSocket recovery backs off during a server outage and delivers the queue after restart`, { timeout: 25_000 }, async (t) => {
  const { page, owner, partner, conversation } = await recoveryClient(t, 'restart');
  await openChat(page, partner.user.displayName);
  const before = (await attempts(page)).length;
  const port = server.address.port;
  await server.stop();
  await page.locator('.status-bar[data-status="offline"]').waitFor({ timeout: 3_000 });
  await clickSend(page, 'Queued during server restart');
  await page.locator('.status-bar').getByText(/1 message waiting to send/).waitFor();
  try {
    await page.waitForFunction((before) => window.wsTest.sockets.length >= before + 2, before, { timeout: 8_000 });
    const started = await attempts(page);
    assert.ok(started[before + 1] - started[before] >= 800, 'Retry attempts spread out during a real server outage');
  } finally {
    process.env.PORT = String(port);
    server = await start();
  }

  await online(page, 'ws', 10_000);
  await page.locator('.bubble-row.mine').filter({ hasText: 'Queued during server restart' }).getByLabel('Sent').waitFor();
  await page.getByRole('heading', { name: partner.user.displayName }).waitFor();
  const messages = await request(`conversations/${conversation.id}/messages`, { token: owner.token });
  assert.equal(messages.filter(({ text }) => text === 'Queued during server restart').length, 1);
  await expectServerConnections(page, 1);
});


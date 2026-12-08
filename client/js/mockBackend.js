/**
 * mockBackend.js — a FAKE server that lives inside the browser.
 *
 * Why? So the frontend can be built and tested before the real
 * Node.js server (Person B) and database (Person C) are ready.
 *
 * How it pretends to be a server:
 *   - "Database"  = localStorage (shared by all tabs of this browser)
 *   - "Push"      = BroadcastChannel (a message sent in one tab
 *                    reaches every other tab, like the server pushing
 *                    to every connected phone)
 *
 * So: open the app in TWO tabs, log in as two different users,
 * and they can chat with each other — no server needed.
 *
 * It behaves like the real server we agreed on (see API-CONTRACT.md):
 * same field names, it ignores duplicate messageIds, and it gives every
 * stored message a serverTime used for "give me what I missed".
 */

const DB_KEY = 'mock_db_v1';
const PRESENCE_KEY = 'mock_presence_v1';
// A tab counts as connected while it keeps "beating". A tab that crashed
// (no clean goodbye) stops beating and becomes offline after this long.
export const HEARTBEAT_MS = 5000;
const STALE_MS = 3 * HEARTBEAT_MS;
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('mock-chat-server') : null;

/* ---------------- sample data ---------------- */

function seed() {
  const now = Date.now();
  const min = 60 * 1000;
  const users = [
    { id: 'u_ali', username: 'ali', displayName: 'Ali Hassan', password: '1234' },
    { id: 'u_sara', username: 'sara', displayName: 'Sara Ahmed', password: '1234' },
    { id: 'u_omar', username: 'omar', displayName: 'Omar Khaled', password: '1234' },
    { id: 'u_mona', username: 'mona', displayName: 'Mona Adel', password: '1234' },
  ];
  const conversations = [
    { id: 'c_ali_sara', type: 'private', name: null, members: ['u_ali', 'u_sara'], createdAt: now - 90 * min },
    { id: 'c_ali_omar', type: 'private', name: null, members: ['u_ali', 'u_omar'], createdAt: now - 80 * min },
    { id: 'g_team', type: 'group', name: 'Networks Team', members: ['u_ali', 'u_sara', 'u_omar', 'u_mona'], createdAt: now - 70 * min },
  ];
  let t = now - 60 * min;
  const m = (conversationId, senderId, text) => {
    t += 3 * min;
    const sender = users.find((u) => u.id === senderId);
    return {
      messageId: `seed_${t}`,
      conversationId,
      senderId,
      senderName: sender.displayName,
      text,
      encrypted: false,
      nonce: null,
      sentAt: t,
      serverTime: t,
    };
  };
  const messages = [
    m('c_ali_sara', 'u_sara', 'Hey Ali! Did you finish the chat screen?'),
    m('c_ali_sara', 'u_ali', 'Almost, working on the connection status bar now'),
    m('c_ali_sara', 'u_sara', 'Nice 👌'),
    m('g_team', 'u_omar', 'Server is running on my laptop, port 3000'),
    m('g_team', 'u_mona', 'Database schema is ready'),
    m('g_team', 'u_sara', "Let's test with two phones tomorrow"),
    m('c_ali_omar', 'u_omar', 'Can you send me the API contract?'),
  ];
  return { users, conversations, messages, lastServerTime: t };
}

function load() {
  try {
    const db = JSON.parse(localStorage.getItem(DB_KEY));
    if (db && db.users) return db;
  } catch { /* broken data → start again */ }
  const db = seed();
  save(db);
  return db;
}

function save(db) {
  try {
    localStorage.setItem(DB_KEY, JSON.stringify(db));
  } catch {
    // the fake server lives in localStorage (~5 MB); a few voice messages can fill it
    fail('Mock storage is full: use Settings → "Reset sample data", or the real server');
  }
}

const publicUser = ({ password, ...u }) => u; // never send the password back

function fail(message) {
  throw new Error(message);
}

/* ---------------- the fake "endpoints" ---------------- */

export const mockBackend = {
  register({ username, password, displayName }) {
    const db = load();
    username = (username || '').trim().toLowerCase();
    if (!username || !password) fail('Username and password are required');
    if (db.users.some((u) => u.username === username)) fail('Username already taken');
    const user = { id: `u_${username}`, username, displayName: displayName?.trim() || username, password };
    db.users.push(user);
    save(db);
    return { user: publicUser(user), token: user.id };
  },

  login({ username, password }) {
    const db = load();
    const user = db.users.find((u) => u.username === (username || '').trim().toLowerCase());
    if (!user || user.password !== password) fail('Wrong username or password');
    return { user: publicUser(user), token: user.id };
  },

  // In mock mode the "token" is simply the user id.
  me(token) {
    const user = load().users.find((u) => u.id === token);
    if (!user) fail('Not logged in');
    return publicUser(user);
  },

  listUsers() {
    return load().users.map((u) => ({ ...publicUser(u), ...this.presenceOf(u.id) }));
  },

  /* ---- presence ("online" / "last seen"), like the real server tracks open connections ---- */

  /** A tab of `userId` is connected (called on connect and every HEARTBEAT_MS). */
  heartbeat(userId, tabId) {
    const all = loadPresence();
    const wasOnline = isOnline(all[userId]);
    all[userId] = all[userId] || { tabs: {}, lastSeen: null };
    all[userId].tabs[tabId] = Date.now();
    savePresence(all);
    if (!wasOnline) broadcast({ type: 'presence', ...this.presenceOf(userId) });
  },

  /** A tab of `userId` disconnected. If it was the last one → offline, lastSeen = now. */
  leave(userId, tabId) {
    const all = loadPresence();
    const p = all[userId];
    if (!p?.tabs[tabId]) return;
    delete p.tabs[tabId];
    if (!isOnline(p)) p.lastSeen = Date.now();
    savePresence(all);
    if (!isOnline(p)) broadcast({ type: 'presence', ...this.presenceOf(userId) });
  },

  presenceOf(userId) {
    const p = loadPresence()[userId];
    if (!p) return { userId, online: false, lastSeen: null };
    if (isOnline(p)) return { userId, online: true, lastSeen: null };
    // Crashed tabs: their last beat is when we last saw them.
    const lastBeat = Math.max(0, ...Object.values(p.tabs));
    return { userId, online: false, lastSeen: Math.max(p.lastSeen || 0, lastBeat) || null };
  },

  listConversations(userId) {
    const db = load();
    const pins = db.pins?.[userId] || {};
    return db.conversations
      .filter((c) => c.members.includes(userId))
      .map((c) => ({ ...c, pinnedAt: pins[c.id] ?? null }));
  },

  /** Pin / unpin a chat for this user (max 3, like WhatsApp). Same rules as the real server. */
  setPinned(userId, conversationId, pinned) {
    const db = load();
    const conv = db.conversations.find((c) => c.id === conversationId);
    if (!conv || !conv.members.includes(userId)) fail('Not a member of this chat');
    db.pins = db.pins || {};
    const mine = (db.pins[userId] = db.pins[userId] || {});
    if (!pinned) delete mine[conversationId];
    else if (!mine[conversationId]) {
      if (Object.keys(mine).length >= 3) fail('You can only pin 3 chats');
      mine[conversationId] = Date.now();
    }
    save(db);
    const pinnedAt = mine[conversationId] ?? null;
    broadcast({ type: 'pin', userId, conversationId, pinnedAt }); // my other tabs
    return { conversationId, pinnedAt };
  },

  createPrivate(userId, otherUserId) {
    const db = load();
    const existing = db.conversations.find(
      (c) => c.type === 'private' && c.members.includes(userId) && c.members.includes(otherUserId)
    );
    if (existing) return existing;
    const conv = {
      id: `c_${Date.now().toString(36)}`,
      type: 'private',
      name: null,
      members: [userId, otherUserId],
      createdAt: Date.now(),
    };
    db.conversations.push(conv);
    save(db);
    broadcast({ type: 'conversation', payload: conv });
    return conv;
  },

  createGroup(userId, name, memberIds) {
    if (!name?.trim()) fail('Group name is required');
    const db = load();
    const members = [...new Set([userId, ...memberIds])];
    if (members.length < 3) fail('Pick at least 2 other people for a group');
    const conv = { id: `g_${Date.now().toString(36)}`, type: 'group', name: name.trim(), members, createdAt: Date.now() };
    db.conversations.push(conv);
    save(db);
    broadcast({ type: 'conversation', payload: conv });
    return conv;
  },

  getMessages(userId, conversationId) {
    const db = load();
    const conv = db.conversations.find((c) => c.id === conversationId);
    if (!conv || !conv.members.includes(userId)) fail('Not a member of this chat');
    return db.messages.filter((m) => m.conversationId === conversationId);
  },

  /** Everything for this user that the server stored after `since`. */
  getMissed(userId, since = 0) {
    const db = load();
    const mine = new Set(db.conversations.filter((c) => c.members.includes(userId)).map((c) => c.id));
    // New messages, AND old messages whose ticks changed while we were away.
    return db.messages.filter((m) => mine.has(m.conversationId) && (m.serverTime > since || (m.receiptTime || 0) > since));
  },

  /**
   * A phone says "I got (delivered) / I saw (read) these messages".
   * Saved on each message, then pushed to the chat so the sender's ticks change.
   */
  storeReceipt(userId, { conversationId, messageIds = [], status }) {
    if (status !== 'delivered' && status !== 'read') fail('Bad receipt status');
    const db = load();
    const conv = db.conversations.find((c) => c.id === conversationId);
    if (!conv || !conv.members.includes(userId)) fail('Not a member of this chat');

    const time = nextServerTime(db);
    const changed = [];
    for (const m of db.messages) {
      if (m.conversationId !== conversationId || !messageIds.includes(m.messageId) || m.senderId === userId) continue;
      const deliveredTo = new Set(m.deliveredTo || []).add(userId);
      const readBy = new Set(m.readBy || []);
      if (status === 'read') readBy.add(userId);
      if (deliveredTo.size === (m.deliveredTo || []).length && readBy.size === (m.readBy || []).length) continue;
      m.deliveredTo = [...deliveredTo];
      m.readBy = [...readBy];
      m.receiptTime = time;
      changed.push(m.messageId);
    }
    if (changed.length === 0) return;
    save(db);
    broadcast({ type: 'receipt', status, conversationId, messageIds: changed, userId });
  },

  /**
   * Called by MockTransport when a phone sends a message.
   * Returns the ack. If the messageId was already stored (a resend),
   * it is NOT stored again — that is how "no duplication" works.
   */
  storeMessage(userId, message) {
    const db = load();
    const conv = db.conversations.find((c) => c.id === message.conversationId);
    if (!conv || !conv.members.includes(userId)) fail('Not a member of this chat');

    const already = db.messages.find((m) => m.messageId === message.messageId);
    if (already) return { type: 'ack', messageId: already.messageId, serverTime: already.serverTime, duplicate: true };

    const serverTime = nextServerTime(db);
    const stored = { ...message, senderId: userId, serverTime, deliveredTo: [], readBy: [] };
    db.messages.push(stored);
    save(db);
    broadcast({ type: 'message', payload: stored });
    return { type: 'ack', messageId: stored.messageId, serverTime };
  },

  /** P2P signaling: pass { to, data } on to the other user's tabs. */
  signal(fromUserId, { to, data }) {
    broadcast({ type: 'signal', from: fromUserId, to, data });
  },

  /** Listen to "pushes" from other tabs. Returns a function to stop listening. */
  subscribe(callback) {
    if (!channel) return () => {};
    const handler = (e) => callback(e.data);
    channel.addEventListener('message', handler);
    return () => channel.removeEventListener('message', handler);
  },

  /** Wipe the fake database back to the sample data. */
  reset() {
    localStorage.removeItem(DB_KEY);
    load();
  },
};

/** One clock for messages AND receipts, always increasing (so "missed?since=" catches both). */
function nextServerTime(db) {
  db.lastServerTime = Math.max(Date.now(), db.lastServerTime + 1);
  return db.lastServerTime;
}

function loadPresence() {
  try {
    return JSON.parse(localStorage.getItem(PRESENCE_KEY)) || {};
  } catch {
    return {};
  }
}

function savePresence(all) {
  localStorage.setItem(PRESENCE_KEY, JSON.stringify(all));
}

const isOnline = (p) => !!p && Object.values(p.tabs).some((beat) => Date.now() - beat < STALE_MS);

function broadcast(frame) {
  channel?.postMessage(frame);
}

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
  localStorage.setItem(DB_KEY, JSON.stringify(db));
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
    return load().users.map(publicUser);
  },

  listConversations(userId) {
    return load().conversations.filter((c) => c.members.includes(userId));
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
    return db.messages.filter((m) => mine.has(m.conversationId) && m.serverTime > since);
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

    const serverTime = Math.max(Date.now(), db.lastServerTime + 1);
    const stored = { ...message, senderId: userId, serverTime };
    db.messages.push(stored);
    db.lastServerTime = serverTime;
    save(db);
    broadcast({ type: 'message', payload: stored });
    return { type: 'ack', messageId: stored.messageId, serverTime };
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

function broadcast(frame) {
  channel?.postMessage(frame);
}

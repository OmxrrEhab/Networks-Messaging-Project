/**
 * contract-stub-server.js — DEV TOOL ONLY. This is NOT our real server.
 *
 * The real server (Node.js + SQLite) is built by Person B and Person C.
 * This tiny in-memory stub just follows API-CONTRACT.md so the frontend's
 * LIVE mode (real WebSocket + real SSE) can be tested before theirs is ready.
 * It can also serve as an example of the frames the frontend expects.
 *
 * Run:   cd client/dev && npm install && node contract-stub-server.js
 * Open:  http://<laptop-ip>:3000/?live=1   (on phones on the same Wi-Fi)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const STATIC_DIR = path.join(__dirname, '..');

/* ---------- in-memory "database" ---------- */
const users = ['ali', 'sara', 'omar', 'mona'].map((u) => ({
  id: `u_${u}`, username: u, displayName: u[0].toUpperCase() + u.slice(1), password: '1234',
}));
const conversations = [
  { id: 'c_ali_sara', type: 'private', name: null, members: ['u_ali', 'u_sara'], createdAt: Date.now() },
  { id: 'g_team', type: 'group', name: 'Networks Team', members: users.map((u) => u.id), createdAt: Date.now() },
];
const messages = [];
let lastServerTime = 0;

const publicUser = ({ password, ...u }) => u;
const userFromToken = (token) => users.find((u) => u.id === token); // stub: token = user id

/* ---------- live connections: userId → Set of senders ---------- */
const clients = new Map();
const lastSeen = new Map(); // userId → ms when their LAST connection closed

/** Presence ("online" / "last seen") = does this user have at least one open connection? */
const presenceOf = (userId) => ({ userId, online: (clients.get(userId)?.size || 0) > 0, lastSeen: lastSeen.get(userId) ?? null });

/** Tell everyone who shares a chat with `userId` (and their other devices). */
function pushPresence(userId) {
  const audience = new Set(conversations.filter((c) => c.members.includes(userId)).flatMap((c) => c.members));
  audience.add(userId);
  pushTo(audience, { type: 'presence', ...presenceOf(userId) });
}

function addClient(userId, sendFn) {
  if (!clients.has(userId)) clients.set(userId, new Set());
  clients.get(userId).add(sendFn);
  if (clients.get(userId).size === 1) pushPresence(userId); // first device → online
  return () => {
    clients.get(userId).delete(sendFn);
    if (clients.get(userId).size === 0) { // last device gone → offline, remember when
      lastSeen.set(userId, Date.now());
      pushPresence(userId);
    }
  };
}
function pushTo(userIds, frame, exceptSend) {
  for (const id of userIds) for (const send of clients.get(id) || []) if (send !== exceptSend) send(frame);
}

/** Shared by BOTH protocols: store (once) + route + return ack. */
function handleIncomingMessage(user, payload, senderSend) {
  const conv = conversations.find((c) => c.id === payload?.conversationId);
  if (!conv || !conv.members.includes(user.id)) return { type: 'nack', messageId: payload?.messageId, error: 'Not a member' };
  const existing = messages.find((m) => m.messageId === payload.messageId);
  if (existing) return { type: 'ack', messageId: existing.messageId, serverTime: existing.serverTime, duplicate: true };
  const stored = { ...payload, senderId: user.id, senderName: user.displayName, serverTime: nextServerTime(), deliveredTo: [], readBy: [] };
  messages.push(stored);
  pushTo(conv.members, { type: 'message', payload: stored }, senderSend);
  return { type: 'ack', messageId: stored.messageId, serverTime: stored.serverTime };
}

/** One increasing clock for messages AND receipts (so "missed?since=" catches both). */
function nextServerTime() {
  lastServerTime = Math.max(Date.now(), lastServerTime + 1);
  return lastServerTime;
}

/** Shared by BOTH protocols: "user got (delivered) / saw (read) these messages". */
function handleReceipt(user, { conversationId, messageIds = [], status } = {}) {
  const conv = conversations.find((c) => c.id === conversationId);
  if (!conv || !conv.members.includes(user.id) || !['delivered', 'read'].includes(status)) return false;
  const time = nextServerTime();
  const changed = [];
  for (const m of messages) {
    if (m.conversationId !== conversationId || !messageIds.includes(m.messageId) || m.senderId === user.id) continue;
    const before = m.deliveredTo.length + m.readBy.length;
    if (!m.deliveredTo.includes(user.id)) m.deliveredTo.push(user.id);
    if (status === 'read' && !m.readBy.includes(user.id)) m.readBy.push(user.id);
    if (m.deliveredTo.length + m.readBy.length === before) continue;
    m.receiptTime = time;
    changed.push(m.messageId);
  }
  if (changed.length) pushTo(conv.members, { type: 'receipt', status, conversationId, messageIds: changed, userId: user.id });
  return true;
}

/* ---------- HTTP ---------- */
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const token = (req.headers.authorization || '').replace('Bearer ', '') || url.searchParams.get('token');
  const me = userFromToken(token);

  if (url.pathname === '/api/login' && req.method === 'POST') {
    const { username, password } = await readBody(req);
    const u = users.find((x) => x.username === username && x.password === password);
    return u ? json(res, 200, { user: publicUser(u), token: u.id }) : json(res, 401, { error: 'Wrong username or password' });
  }
  if (url.pathname === '/api/register' && req.method === 'POST') {
    const { username, password, displayName } = await readBody(req);
    if (!username || !password) return json(res, 400, { error: 'Username and password are required' });
    if (users.some((u) => u.username === username)) return json(res, 409, { error: 'Username already taken' });
    const u = { id: `u_${username}`, username, displayName: displayName || username, password };
    users.push(u);
    return json(res, 201, { user: publicUser(u), token: u.id });
  }

  if (url.pathname === '/sse') {
    if (!me) return json(res, 401, { error: 'Not logged in' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    const send = (frame) => res.write(`data: ${JSON.stringify(frame)}\n\n`);
    const remove = addClient(me.id, send);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { clearInterval(ping); remove(); });
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    if (!me) return json(res, 401, { error: 'Not logged in' });
    const mine = conversations.filter((c) => c.members.includes(me.id));
    if (url.pathname === '/api/me') return json(res, 200, publicUser(me));
    if (url.pathname === '/api/users') {
      return json(res, 200, users.map((u) => { const { online, lastSeen } = presenceOf(u.id); return { ...publicUser(u), online, lastSeen }; }));
    }
    if (url.pathname === '/api/conversations') return json(res, 200, mine);
    if (url.pathname === '/api/messages/missed') {
      const since = Number(url.searchParams.get('since') || 0);
      const ids = new Set(mine.map((c) => c.id));
      // new messages + old ones whose receipts changed after `since`
      return json(res, 200, messages.filter((m) => ids.has(m.conversationId) && (m.serverTime > since || (m.receiptTime || 0) > since)));
    }
    const hist = url.pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/);
    if (hist) {
      const id = decodeURIComponent(hist[1]);
      if (!mine.some((c) => c.id === id)) return json(res, 403, { error: 'Not a member' });
      return json(res, 200, messages.filter((m) => m.conversationId === id));
    }
    if (url.pathname === '/api/conversations/private' && req.method === 'POST') {
      const { userId } = await readBody(req);
      let conv = mine.find((c) => c.type === 'private' && c.members.includes(userId));
      if (!conv) {
        conv = { id: `c_${Date.now().toString(36)}`, type: 'private', name: null, members: [me.id, userId], createdAt: Date.now() };
        conversations.push(conv);
        pushTo(conv.members, { type: 'conversation', payload: conv });
      }
      return json(res, 200, conv);
    }
    if (url.pathname === '/api/groups' && req.method === 'POST') {
      const { name, memberIds = [] } = await readBody(req);
      const conv = { id: `g_${Date.now().toString(36)}`, type: 'group', name, members: [...new Set([me.id, ...memberIds])], createdAt: Date.now() };
      conversations.push(conv);
      pushTo(conv.members, { type: 'conversation', payload: conv });
      return json(res, 201, conv);
    }
    if (url.pathname === '/api/send' && req.method === 'POST') {
      const frame = await readBody(req);
      const ack = handleIncomingMessage(me, frame.payload, null);
      return json(res, ack.type === 'nack' ? 403 : 200, ack.type === 'nack' ? { error: ack.error } : ack);
    }
    if (url.pathname === '/api/signal' && req.method === 'POST') {
      const { to, data } = await readBody(req);
      pushTo([to], { type: 'signal', from: me.id, data });
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/receipt' && req.method === 'POST') {
      const ok = handleReceipt(me, await readBody(req));
      return ok ? json(res, 200, { ok: true }) : json(res, 403, { error: 'Bad receipt' });
    }
    return json(res, 404, { error: 'Unknown endpoint' });
  }

  // static files (the frontend)
  const file = path.join(STATIC_DIR, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!file.startsWith(STATIC_DIR)) return json(res, 403, { error: 'No' });
  fs.readFile(file, (err, data) => {
    if (err) return json(res, 404, { error: 'Not found' });
    // This IS a server → the page must use live mode (otherwise each phone runs its own fake backend).
    if (path.basename(file) === 'index.html') data = data.toString('utf8').replace('<head>', '<head><script>window.CHAT_SERVER = true;</script>');
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (socket, req) => {
  const me = userFromToken(new URL(req.url, 'http://x').searchParams.get('token'));
  if (!me) return socket.close(4001, 'Not logged in');
  const send = (frame) => socket.readyState === 1 && socket.send(JSON.stringify(frame));
  const remove = addClient(me.id, send);
  socket.on('message', (raw) => {
    let frame;
    try { frame = JSON.parse(raw); } catch { return send({ type: 'error', message: 'Bad JSON' }); }
    if (frame.type === 'message') send(handleIncomingMessage(me, frame.payload, send));
    else if (frame.type === 'receipt') handleReceipt(me, frame);
    else if (frame.type === 'signal') pushTo([frame.to], { type: 'signal', from: me.id, data: frame.data });
  });
  socket.on('close', remove); // one phone leaving does not affect the others
});

server.listen(PORT, '0.0.0.0', () => console.log(`Stub server on http://0.0.0.0:${PORT}  (open /?live=1)`));

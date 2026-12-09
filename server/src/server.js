/**
 * server.js — the chat server (Node.js). Follows client/API-CONTRACT.md.
 *
 *   HTTP REST   /api/...        register, login, chats, history, missed messages
 *   Protocol 1  /ws             WebSocket: one two-way connection
 *   Protocol 2  /sse + POST     Server-Sent Events down, HTTP POST up
 *   Static      /               serves the web app in ../client
 *
 * Two doors to the SAME app: http://<ip>:3000 and https://<ip>:3443.
 * HTTPS (self-signed, see tls.js) is needed because phones only allow the
 * microphone (voice messages) on secure pages.
 *
 * Both protocols end up in the SAME functions (handleMessage, handleReceipt),
 * so they behave identically; only the pipe is different.
 *
 * Run:  cd server && npm install && npm start      → http://<laptop-ip>:3000
 */

const http = require('http');
const https = require('https');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const db = require('./db');
const { getCertificate } = require('./tls');

const PORT = Number(process.env.PORT) || 3000;
const CLIENT_DIR = path.resolve(__dirname, '..', '..', 'client');
// HTTPS_PORT=off turns HTTPS off.
const HTTPS_PORT = process.env.HTTPS_PORT === 'off' ? null : Number(process.env.HTTPS_PORT) || 3443;
// Big enough for a 2-minute voice message (base64, maybe encrypted) inside one frame.
const MAX_BODY = 2 * 1024 * 1024;

/* =========================================================
   Live connections: userId → Set of "send" functions.
   One user can have several devices / tabs open.
   ========================================================= */

const connections = new Map();

function pushTo(userIds, frame, except = null) {
  for (const id of userIds) {
    for (const send of connections.get(id) || []) if (send !== except) send(frame);
  }
}

/** "online" while the user has at least one open connection. */
const presenceOf = (userId) => {
  const online = (connections.get(userId)?.size || 0) > 0;
  return { userId, online, lastSeen: online ? null : db.getUser(userId)?.lastSeen ?? null };
};

function pushPresence(userId) {
  pushTo(new Set([userId, ...db.contactsOf(userId)]), { type: 'presence', ...presenceOf(userId) });
}

/** Register a live connection. Returns a function to call when it closes. */
function addConnection(userId, send) {
  if (!connections.has(userId)) connections.set(userId, new Set());
  const mine = connections.get(userId);
  mine.add(send);
  if (mine.size === 1) pushPresence(userId); // first device → online
  log(`+ ${userId} connected (${mine.size} device(s))`);
  return () => {
    mine.delete(send);
    if (mine.size === 0) {
      connections.delete(userId);
      db.setLastSeen(userId, Date.now()); // last device gone → "last seen"
      pushPresence(userId);
    }
    log(`- ${userId} disconnected`);
  };
}

/* =========================================================
   Logout: close the live connections opened with that token.
   Without this, a logged-out token's open WebSocket / SSE stream
   would keep receiving messages until it disconnected by itself.
   ========================================================= */

const closersByToken = new Map(); // token → Set of functions that close one connection

/** Remember how to close a connection opened with `token`. Returns a function that forgets it. */
function trackToken(token, close) {
  if (!closersByToken.has(token)) closersByToken.set(token, new Set());
  const mine = closersByToken.get(token);
  mine.add(close);
  return () => {
    mine.delete(close);
    if (mine.size === 0) closersByToken.delete(token);
  };
}

function closeConnectionsOf(token) {
  for (const close of [...(closersByToken.get(token) || [])]) close();
}

/* =========================================================
   Frame handlers shared by BOTH protocols
   ========================================================= */

/** Store (once) → ack → push to the other members. Returns the ack/nack frame. */
function handleMessage(user, payload, senderSend) {
  try {
    const { message, duplicate } = db.storeMessage(user, payload);
    if (!duplicate) {
      const conv = db.getConversation(message.conversationId);
      pushTo(conv.members, { type: 'message', payload: message }, senderSend);
      stats.messages++;
    }
    return { type: 'ack', messageId: message.messageId, serverTime: message.serverTime, ...(duplicate && { duplicate: true }) };
  } catch (err) {
    if (err instanceof db.ClientError) return { type: 'nack', messageId: payload?.messageId, error: err.message, status: err.status };
    throw err;
  }
}

function handleReceipt(user, { conversationId, messageIds, status } = {}) {
  const changed = db.storeReceipt(user.id, conversationId, messageIds, status);
  if (changed.length) {
    const conv = db.getConversation(conversationId);
    pushTo(conv.members, { type: 'receipt', status, conversationId, messageIds: changed, userId: user.id });
  }
}

/**
 * P2P signaling: pass an offer / answer / ICE candidate to ONE other user.
 * The server only introduces the two phones; their chat then goes directly
 * between them (WebRTC data channel) and never comes through here.
 * Only allowed between people who share a chat.
 */
function relaySignal(user, { to, data } = {}) {
  if (typeof to !== 'string' || !data || typeof data !== 'object') throw new db.ClientError(400, 'Bad signal');
  if (!db.contactsOf(user.id).includes(to) || to === user.id) throw new db.ClientError(403, 'Not your contact');
  if (JSON.stringify(data).length > 16 * 1024) throw new db.ClientError(413, 'Signal too big');
  pushTo([to], { type: 'signal', from: user.id, data });
  stats.signals++;
}

/* =========================================================
   HTTP
   ========================================================= */

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new db.ClientError(413, 'Request too big'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(new db.ClientError(400, 'Body is not JSON'));
      }
    });
    req.on('error', reject);
  });
}

function tokenOf(req, url) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : url.searchParams.get('token');
}

/** Users with their presence (never the password). */
const usersWithPresence = () => db.listUsers().map((u) => ({ ...u, ...presenceOf(u.id), userId: undefined }));

/** REST routes. `me` is null for the two public ones. */
async function api(req, res, url, me) {
  const route = `${req.method} ${url.pathname}`;

  if (route === 'POST /api/register') {
    const result = db.register(await readBody(req));
    // Everyone online sees the new user in "New chat" right away.
    pushTo(connections.keys(), { type: 'user', payload: { ...result.user, online: false } });
    return json(res, 201, result);
  }
  if (route === 'POST /api/login') return json(res, 200, db.login(await readBody(req)));

  if (!me) return json(res, 401, { error: 'Not logged in' });

  switch (route) {
    case 'GET /api/me':
      return json(res, 200, me);
    case 'POST /api/logout': {
      const token = tokenOf(req, url);
      db.logout(token);           // the token stops working for new requests...
      closeConnectionsOf(token);  // ...and its open WebSocket / SSE connections are closed
      return json(res, 200, { ok: true });
    }
    case 'GET /api/users':
      return json(res, 200, usersWithPresence());
    case 'GET /api/conversations':
      return json(res, 200, db.conversationsOf(me.id));
    case 'POST /api/conversations/private': {
      const { userId } = await readBody(req);
      const { conversation, created } = db.getOrCreatePrivate(me.id, userId);
      if (created) pushTo(conversation.members, { type: 'conversation', payload: conversation });
      return json(res, 200, conversation);
    }
    case 'POST /api/groups': {
      const { name, memberIds } = await readBody(req);
      const conversation = db.createGroup(me.id, name, Array.isArray(memberIds) ? memberIds : []);
      pushTo(conversation.members, { type: 'conversation', payload: conversation });
      return json(res, 201, conversation);
    }
    case 'GET /api/messages/missed':
      return json(res, 200, db.missedSince(me.id, Number(url.searchParams.get('since')) || 0));
    case 'POST /api/send': {
      // Protocol 2 (SSE): the HTTP response IS the ack.
      const frame = await readBody(req);
      const ack = handleMessage(me, frame.payload, null);
      return ack.type === 'nack' ? json(res, ack.status || 400, { error: ack.error }) : json(res, 200, ack);
    }
    case 'POST /api/receipt':
      handleReceipt(me, await readBody(req));
      return json(res, 200, { ok: true });
    case 'POST /api/signal':
      relaySignal(me, await readBody(req));
      return json(res, 200, { ok: true });
    case 'GET /api/stats':
      return json(res, 200, statsSnapshot());
  }

  // Pin / unpin a chat (per user). The user's OTHER devices get a 'pin' frame.
  const pin = url.pathname.match(/^\/api\/conversations\/([^/]+)\/pin$/);
  if (pin && req.method === 'PUT') {
    const conversationId = decodeURIComponent(pin[1]);
    const { pinned } = await readBody(req);
    const pinnedAt = db.setPinned(me.id, conversationId, !!pinned);
    pushTo([me.id], { type: 'pin', conversationId, pinnedAt });
    return json(res, 200, { conversationId, pinnedAt });
  }

  const history = url.pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/);
  if (history && req.method === 'GET') {
    const id = decodeURIComponent(history[1]);
    if (!db.isMember(id, me.id)) return json(res, 403, { error: 'Not a member of this chat' });
    return json(res, 200, db.messagesOf(id));
  }

  return json(res, 404, { error: 'Unknown endpoint' });
}

/** Protocol 2, receiving half: one long-lived response, one "data:" line per frame. */
function openSse(req, res, me, token) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  const send = (frame) => res.write(`data: ${JSON.stringify(frame)}\n\n`);
  const remove = addConnection(me.id, send);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000); // keep NATs / proxies from closing it
  let closed = false;
  const cleanup = () => {
    if (closed) return; // runs once, whether the phone left or the user logged out
    closed = true;
    clearInterval(ping);
    remove();
    untrack();
  };
  const untrack = trackToken(token, () => {
    cleanup();
    res.end(); // logout: end the stream
  });
  req.on('close', cleanup);
}

/* ---------- static files (the web app) ---------- */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(res, url) {
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.join(CLIENT_DIR, rel);
  if (!file.startsWith(CLIENT_DIR + path.sep) || rel.includes('/dev/')) return json(res, 403, { error: 'Forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) return json(res, 404, { error: 'Not found' });
    if (rel === '/index.html') {
      // Tell the page it is served by the REAL server (→ live mode, no ?live=1 needed)
      // and where the https door is (→ voice recording on phones).
      data = data.toString('utf8').replace('<head>',
        `<head>\n  <script>window.CHAT_SERVER = true; window.CHAT_HTTPS_PORT = ${HTTPS_PORT ?? 'null'};</script>`);
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

/** Every HTTP request, from the http AND the https server. */
async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  stats.httpRequests++;
  try {
    const token = tokenOf(req, url);
    const me = db.userFromToken(token);
    if (url.pathname === '/sse') return me ? openSse(req, res, me, token) : json(res, 401, { error: 'Not logged in' });
    if (url.pathname.startsWith('/api/')) return await api(req, res, url, me);
    return serveStatic(res, url);
  } catch (err) {
    if (err instanceof db.ClientError) return json(res, err.status, { error: err.message });
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: 'Server error' });
  }
}

/* =========================================================
   Protocol 1: WebSocket
   ========================================================= */

// One WebSocket endpoint shared by the http AND the https server (ws:// and wss://).
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY });

function acceptWebSockets(srv) {
  srv.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://localhost').pathname !== '/ws') return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
}

wss.on('connection', (socket, req) => {
  const token = new URL(req.url, 'http://localhost').searchParams.get('token');
  const me = db.userFromToken(token);
  if (!me) return socket.close(4001, 'Not logged in');

  const send = (frame) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(frame));
  const remove = addConnection(me.id, send);
  const untrack = trackToken(token, () => socket.close(4001, 'Logged out'));

  // Detect dead phones (Wi-Fi gone without a goodbye): ping every 20 s.
  socket.isAlive = true;
  socket.on('pong', () => { socket.isAlive = true; });

  socket.on('message', (raw) => {
    let frame;
    try {
      frame = JSON.parse(raw);
    } catch {
      return send({ type: 'error', message: 'Bad JSON' });
    }
    try {
      if (frame.type === 'message') send(handleMessage(me, frame.payload, send));
      else if (frame.type === 'receipt') handleReceipt(me, frame);
      else if (frame.type === 'signal') relaySignal(me, frame);
      else send({ type: 'error', message: `Unknown frame type: ${frame.type}` });
    } catch (err) {
      if (err instanceof db.ClientError) return send({ type: 'error', message: err.message });
      console.error(err);
    }
  });

  socket.on('close', () => {
    remove();
    untrack();
  });
  socket.on('error', () => socket.close());
});

setInterval(() => {
  for (const socket of wss.clients) {
    if (!socket.isAlive) socket.terminate(); // → 'close' → offline / last seen
    else {
      socket.isAlive = false;
      socket.ping();
    }
  }
}, 20000).unref();

/* =========================================================
   Small server statistics (GET /api/stats)
   ========================================================= */

const stats = { startedAt: Date.now(), messages: 0, httpRequests: 0, signals: 0 };
function statsSnapshot() {
  return {
    uptimeSec: Math.round((Date.now() - stats.startedAt) / 1000),
    onlineUsers: connections.size,
    openConnections: [...connections.values()].reduce((n, s) => n + s.size, 0),
    messagesSinceStart: stats.messages,
    p2pSignalsRelayed: stats.signals,
    httpRequests: stats.httpRequests,
    storage: db.storageStats(), // users, chats, groups, stored messages... (from the database)
  };
}

function log(...args) {
  if (!process.env.QUIET) console.log(new Date().toISOString().slice(11, 19), ...args);
}

/* ---------- start ---------- */

const server = http.createServer(handleRequest);
acceptWebSockets(server);

const lanIps = () => Object.values(os.networkInterfaces()).flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);

async function start() {
  await new Promise((resolve) => server.listen(PORT, '0.0.0.0', resolve));
  const ips = lanIps();
  let secure = null;
  if (HTTPS_PORT) {
    try {
      const { key, cert, created } = await getCertificate(ips);
      secure = https.createServer({ key, cert }, handleRequest);
      acceptWebSockets(secure);
      await new Promise((resolve, reject) => secure.once('error', reject).listen(HTTPS_PORT, '0.0.0.0', resolve));
      if (created) log('made a new self-signed HTTPS certificate (data/tls/)');
    } catch (err) {
      console.warn(`HTTPS not started (${err.message}). Voice recording on phones needs it.`);
      secure = null;
    }
  }
  console.log(`Chat server running. Database: ${db.DB_FILE}`);
  for (const ip of ['localhost', ...ips]) console.log(`  → http://${ip}:${PORT}`);
  if (secure) {
    console.log('  For voice messages on phones, use the https address (accept the one-time certificate warning):');
    for (const ip of ips) console.log(`  → https://${ip}:${HTTPS_PORT}`);
  }
}

start();

module.exports = { server };

'use strict';

const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');
const { WebSocket, WebSocketServer } = require('ws');
const { createMetrics } = require('../metrics');
const { openDatabase } = require('./db');
const { getCertificate } = require('./tls');

const CLIENT_DIR = path.resolve(__dirname, '../../client');
const MAX_BODY = 2 * 1024 * 1024;
const MAX_BUFFERED = 2 * MAX_BODY;
const MAX_CONNECTIONS = 256;
const MAX_AUTH_REQUESTS = 128;
const WS_HEARTBEAT_MS = 3000;
const SSE_HEARTBEAT_MS = 15_000;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function readPort(name, fallback) {
  const value = process.env[name] ?? String(fallback);
  if (!/^\d+$/.test(value) || Number(value) > 65535) throw new Error(name + ' must be between 0 and 65535');
  return Number(value);
}

const lanIps = () => Object.values(os.networkInterfaces()).flat()
  .filter((entry) => entry && entry.family === 'IPv4' && !entry.internal).map((entry) => entry.address);

async function start() {
  const host = process.env.HOST || '0.0.0.0';
  const port = readPort('PORT', 3000);
  const httpsPort = process.env.HTTPS_PORT === 'off' ? null : readPort('HTTPS_PORT', 3443);
  const { TLS_CERT: certFile, TLS_KEY: keyFile } = process.env;
  if (Boolean(certFile) !== Boolean(keyFile)) throw new Error('Set both TLS_CERT and TLS_KEY');
  const ips = lanIps();
  const tls = httpsPort === null ? null : certFile
    ? { cert: await fs.readFile(certFile), key: await fs.readFile(keyFile) }
    : await getCertificate(ips);

  const db = openDatabase();
  const { ClientError } = db;
  const metrics = createMetrics();
  const stats = { httpRequests: 0, signals: 0 };
  const counts = { total: 0, ws: 0, sse: 0 };
  const connections = new Map();
  const connectionsByToken = new Map();
  const authRequests = new Set();
  const networkSockets = new Set();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY, perMessageDeflate: false });
  const servers = [];
  const heartbeatTimers = [];
  let stopping;
  let secureAddress;

  function pushTo(userIds, frame, except) {
    const json = JSON.stringify(frame);
    const now = Date.now();
    for (const id of userIds) {
      for (const connection of connections.get(id) || []) {
        if (connection === except) continue;
        try {
          if (connection.expiresAt <= now) {
            connection.endSession();
            continue;
          }
          if (connection.send(json) && frame.type === 'message') metrics.recordDelivery(connection.kind);
        } catch {
          connection.close();
        }
      }
    }
  }

  function presenceOf(userId) {
    const online = connections.has(userId);
    return { online, lastSeen: online ? null : db.getUser(userId)?.lastSeen ?? null };
  }

  function pushPresence(userId) {
    if (!stopping) {
      pushTo(new Set([userId, ...db.contactsOf(userId)]), { type: 'presence', userId, ...presenceOf(userId) });
    }
  }

  function attach({ user, token, expiresAt }, connection) {
    connection.expiresAt = expiresAt;
    if (!connections.has(user.id)) connections.set(user.id, new Set());
    if (!connectionsByToken.has(token)) connectionsByToken.set(token, new Set());
    const devices = connections.get(user.id);
    const sessions = connectionsByToken.get(token);
    devices.add(connection);
    sessions.add(connection);
    counts.total++;
    counts[connection.kind]++;
    connection.onClose(() => {
      if (!devices.delete(connection)) return;
      counts.total--;
      counts[connection.kind]--;
      sessions.delete(connection);
      if (!sessions.size) connectionsByToken.delete(token);
      if (!devices.size) {
        connections.delete(user.id);
        if (stopping) return;
        try {
          db.setLastSeen(user.id, Date.now());
          pushPresence(user.id);
        } catch (error) {
          console.error('Could not update presence', error.code || error.name);
        }
      }
    });
    if (devices.size === 1) pushPresence(user.id);
  }

  function revoke(token) {
    if (!token) return;
    db.logout(token);
    for (const connection of connectionsByToken.get(token) || []) connection.endSession();
  }

  function keepAlive(kind) {
    for (const [token, devices] of connectionsByToken) {
      const streams = [...devices].filter((connection) => connection.kind === kind);
      if (!streams.length) continue;
      try {
        const valid = db.userFromToken(token);
        for (const connection of streams) {
          if (valid) connection.heartbeat();
          else connection.endSession();
        }
      } catch (error) {
        console.error('Could not check connection', error.code || error.name);
        for (const connection of streams) connection.close();
      }
    }
  }

  function handleMessage(me, payload, transport, reply, connection) {
    let result;
    try {
      result = db.storeMessage(me, payload);
    } catch (error) {
      if (!(error instanceof ClientError)) throw error;
      const id = payload?.messageId;
      const messageId = typeof id === 'string' && id.length <= 100 ? id : undefined;
      return reply({ type: 'nack', messageId, error: error.message, status: error.status });
    }

    const { message, duplicate } = result;
    metrics.recordSend(transport, duplicate);
    try {
      reply({
        type: 'ack', messageId: message.messageId, serverTime: message.serverTime,
        ...(duplicate && { duplicate: true }),
      });
    } finally {
      if (!duplicate) {
        pushTo(db.getConversation(message.conversationId).members, { type: 'message', payload: message }, connection);
      }
    }
  }

  function handleReceipt(me, { conversationId, messageIds, status }) {
    const { changed, confirmed, time } = db.storeReceipt(me.id, conversationId, messageIds, status);
    metrics.recordAcknowledgement();
    if (changed.length) {
      pushTo(db.getConversation(conversationId).members, {
        type: 'receipt', status, conversationId, messageIds: changed, userId: me.id, receiptTime: time,
      });
    }
    return { conversationId, status, messageIds: confirmed };
  }

  function relaySignal(me, { to, data }) {
    db.validateId(to, 'signal recipient');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ClientError(400, 'Bad signal');
    if (!db.contactsOf(me.id).includes(to) || to === me.id) throw new ClientError(403, 'Not your contact');
    if (Buffer.byteLength(JSON.stringify(data)) > 16 * 1024) throw new ClientError(413, 'Signal too big');
    pushTo([to], { type: 'signal', from: me.id, data });
    stats.signals++;
  }

  function json(res, status, body) {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify(body));
  }

  function jsonObject(text) {
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new ClientError(400, 'Body is not JSON');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ClientError(400, 'Expected a JSON object');
    return body;
  }

  async function readBody(req) {
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      throw new ClientError(415, 'Use application/json');
    }
    if (Number(req.headers['content-length']) > MAX_BODY) throw new ClientError(413, 'Request too big');
    let size = 0;
    const chunks = [];
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > MAX_BODY) throw new ClientError(413, 'Request too big');
      chunks.push(chunk);
    }
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    } catch {
      throw new ClientError(400, 'Use valid UTF-8');
    }
    return jsonObject(text);
  }

  // The HTTP and HTTPS listeners use different names because cookies ignore TCP ports.
  const cookieName = (req) => req.socket.encrypted ? '__Host-chat-session' : 'chat-session';
  function browserToken(req) {
    const prefix = cookieName(req) + '=';
    const cookies = (req.headers.cookie || '').split(';').map((cookie) => cookie.trim())
      .filter((cookie) => cookie.startsWith(prefix));
    return cookies.length === 1 ? cookies[0].slice(prefix.length) : undefined;
  }

  function setBrowserCookie(req, res, token) {
    const secure = req.socket.encrypted ? '; Secure' : '';
    const age = token ? Math.floor(db.SESSION_LIFETIME_MS / 1000) : 0;
    res.setHeader('Set-Cookie', cookieName(req) + '=' + (token || '') +
      '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + age + secure);
  }

  function authenticate(req, expectedUser = req.headers['x-chat-user']) {
    const authorization = req.headers.authorization;
    const fromBrowser = authorization === undefined;
    const token = fromBrowser ? browserToken(req) : /^Bearer ([a-f0-9]{48})$/i.exec(authorization)?.[1];
    const session = db.sessionFromToken(token);
    if (!session || (fromBrowser && expectedUser !== undefined && session.user.id !== expectedUser)) {
      throw new ClientError(401, 'Not logged in');
    }
    return { ...session, token, fromBrowser };
  }

  function checkOrigin(req) {
    const origin = req.headers.origin;
    const scheme = req.socket.encrypted ? 'https' : 'http';
    if (origin !== undefined && origin !== scheme + '://' + req.headers.host) {
      throw new ClientError(403, 'Browser origin is not allowed');
    }
  }

  function requestUrl(req) {
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new ClientError(400, 'Invalid path');
    return new URL(req.url, 'http://chat.local');
  }

  function pathId(segment) {
    try {
      return decodeURIComponent(segment);
    } catch {
      throw new ClientError(400, 'Invalid path');
    }
  }

  function requireMethod(req, res, methods) {
    if (methods.includes(req.method)) return;
    res.setHeader('Allow', methods.join(', '));
    throw new ClientError(405, 'Use ' + methods.join(' or '));
  }

  async function api(req, res, url) {
    const route = req.method + ' ' + url.pathname;
    if (route === 'POST /api/register' || route === 'POST /api/login') {
      const body = await readBody(req);
      if (stopping) throw new ClientError(503, 'Server is stopping');
      if (body.client !== undefined && !['browser', 'native'].includes(body.client)) {
        throw new ClientError(400, 'Unknown client type');
      }
      if (authRequests.size >= MAX_AUTH_REQUESTS) {
        res.setHeader('Retry-After', '1');
        throw new ClientError(503, 'Sign-in is busy, try again shortly');
      }
      const registering = route === 'POST /api/register';
      const work = registering ? db.register(body) : db.login(body);
      authRequests.add(work);
      let result;
      try {
        result = await work;
      } finally {
        authRequests.delete(work);
      }
      if (stopping || res.destroyed) return;
      const { user, token } = result;
      if (body.client === 'browser') {
        revoke(browserToken(req));
        setBrowserCookie(req, res, token);
      }
      if (registering) pushTo(connections.keys(), { type: 'user', payload: { ...user, online: false } });
      return json(res, registering ? 201 : 200, body.client === 'browser' ? { user } : result);
    }

    const { user: me, token, fromBrowser } = authenticate(req);
    async function activeBody() {
      const value = await readBody(req);
      if (stopping) throw new ClientError(503, 'Server is stopping');
      if (!db.userFromToken(token)) throw new ClientError(401, 'Not logged in');
      return value;
    }

    switch (route) {
      case 'GET /api/me':
        return json(res, 200, me);
      case 'POST /api/logout':
        revoke(token);
        if (fromBrowser) setBrowserCookie(req, res);
        return json(res, 200, { ok: true });
      case 'GET /api/users':
        return json(res, 200, db.listUsers().map((user) => ({ ...user, ...presenceOf(user.id) })));
      case 'GET /api/conversations':
        return json(res, 200, db.conversationsOf(me.id));
      case 'POST /api/conversations/private': {
        const { userId } = await activeBody();
        const { conversation, created } = db.getOrCreatePrivate(me.id, userId);
        if (created) pushTo(conversation.members, { type: 'conversation', payload: conversation });
        return json(res, 200, conversation);
      }
      case 'POST /api/groups': {
        const { name, memberIds } = await activeBody();
        const conversation = db.createGroup(me.id, name, memberIds);
        pushTo(conversation.members, { type: 'conversation', payload: conversation });
        return json(res, 201, conversation);
      }
      case 'GET /api/messages/missed': {
        const [since = '0', ...extra] = url.searchParams.getAll('since');
        if (extra.length || !/^\d+$/.test(since) || !Number.isSafeInteger(Number(since))) {
          throw new ClientError(400, 'Invalid since cursor');
        }
        return json(res, 200, db.missedSince(me.id, Number(since)));
      }
      case 'POST /api/send': {
        const frame = await activeBody();
        if (frame.type !== 'message') throw new ClientError(400, 'Expected a message frame');
        return handleMessage(me, frame.payload, 'post', (ack) => {
          if (ack.type === 'nack') json(res, ack.status, { error: ack.error });
          else json(res, 200, ack);
        });
      }
      case 'POST /api/receipt':
        return json(res, 200, { ok: true, ...handleReceipt(me, await activeBody()) });
      case 'POST /api/signal':
        relaySignal(me, await activeBody());
        return json(res, 200, { ok: true });
      case 'GET /api/stats': {
        const snapshot = metrics.snapshot({ ...counts });
        return json(res, 200, {
          ...snapshot,
          uptimeSec: Math.round(snapshot.uptimeSeconds),
          onlineUsers: connections.size,
          openConnections: counts.total,
          messagesSinceStart: snapshot.acceptedMessages,
          p2pSignalsRelayed: stats.signals,
          httpRequests: stats.httpRequests,
          storage: db.storageStats(),
        });
      }
    }

    const conversation = /^\/api\/conversations\/([^/]+)\/(pin|messages)$/.exec(url.pathname);
    if (!conversation) throw new ClientError(404, 'Unknown endpoint');
    const id = pathId(conversation[1]);
    db.validateId(id, 'conversationId');
    if (conversation[2] === 'pin') {
      requireMethod(req, res, ['PUT']);
      const { pinned } = await activeBody();
      if (typeof pinned !== 'boolean') throw new ClientError(400, 'pinned must be a boolean');
      const pinnedAt = db.setPinned(me.id, id, pinned);
      pushTo([me.id], { type: 'pin', conversationId: id, pinnedAt });
      return json(res, 200, { conversationId: id, pinnedAt });
    }

    requireMethod(req, res, ['GET']);
    if (!db.isMember(id, me.id)) throw new ClientError(403, 'Not a member of this chat');
    return json(res, 200, db.messagesOf(id));
  }

  function openSse(res, session) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    let pendingWrites = 0;
    let finishedWrites = 0;
    let blockedAt;
    function write(frame) {
      if (res.destroyed || res.writableEnded) return false;
      if (res.writableLength + Buffer.byteLength(frame) > MAX_BUFFERED) {
        res.destroy();
        return false;
      }
      pendingWrites++;
      res.write(frame, (error) => {
        pendingWrites--;
        finishedWrites++;
        if (error) res.destroy();
      });
      return true;
    }
    attach(session, {
      kind: 'sse',
      send: (value) => write('data: ' + value + '\n\n'),
      heartbeat() {
        if (pendingWrites || res.writableNeedDrain) {
          if (blockedAt === finishedWrites) res.destroy();
          blockedAt = finishedWrites;
        } else {
          blockedAt = undefined;
          write(': ping\n\n');
        }
      },
      onClose: (callback) => res.once('close', callback),
      endSession: () => res.end(),
      close: () => res.destroy(),
    });
  }

  async function serveStatic(req, res, url) {
    requireMethod(req, res, ['GET', 'HEAD']);
    const relative = pathId(url.pathname === '/' ? '/index.html' : url.pathname);
    const staticPath = /^\/(?:index\.html|(?:js|css|vendor)\/[a-z0-9_.\/-]+)$/i;
    if (!staticPath.test(relative) || relative.split('/').some((part) => part.startsWith('.'))) {
      throw new ClientError(404, 'Not found');
    }
    const file = path.join(CLIENT_DIR, relative);
    const type = TYPES[path.extname(file)];
    if (!type) throw new ClientError(404, 'Not found');
    let data;
    try {
      data = await fs.readFile(file);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EISDIR') throw new ClientError(404, 'Not found');
      throw error;
    }
    if (relative === '/index.html') {
      data = data.toString('utf8').replace('<head>',
        '<head>\n  <script>window.CHAT_SERVER = true; window.CHAT_HTTPS_PORT = ' +
        (secureAddress?.port ?? 'null') + ';</script>');
    }
    if (res.destroyed) return;
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  async function handleRequest(req, res) {
    const url = requestUrl(req);
    stats.httpRequests++;
    if (stopping) throw new ClientError(503, 'Server is stopping');
    if (url.pathname === '/health') {
      requireMethod(req, res, ['GET']);
      return json(res, 200, { status: 'ok' });
    }
    if (url.pathname === '/sse') {
      requireMethod(req, res, ['GET']);
      checkOrigin(req);
      const session = authenticate(req, url.searchParams.get('user') ?? undefined);
      if (counts.total >= MAX_CONNECTIONS) throw new ClientError(503, 'Too many connections');
      return openSse(res, session);
    }
    if (url.pathname.startsWith('/api/')) {
      checkOrigin(req);
      return api(req, res, url);
    }
    return serveStatic(req, res, url);
  }

  function onHttp(req, res) {
    res.on('error', () => res.destroy());
    void handleRequest(req, res).catch((error) => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (!req.readableEnded) {
        res.setHeader('Connection', 'close');
        req.resume();
      }
      if (error instanceof ClientError) return json(res, error.status, { error: error.message });
      console.error('Chat request failed', error.code || error.name);
      return json(res, 500, { error: 'Server error' });
    });
  }

  function openWebSocket(socket, req, url) {
    socket.on('error', () => socket.terminate());
    let session;
    try {
      session = authenticate(req, url.searchParams.get('user') ?? undefined);
    } catch (error) {
      if (!(error instanceof ClientError)) console.error('Could not open chat socket', error.code || error.name);
      socket.close(error instanceof ClientError ? 4001 : 1011, 'Session unavailable');
      return;
    }
    const clientId = url.searchParams.get('clientId');
    try {
      if (clientId !== null) db.validateId(clientId, 'clientId');
    } catch {
      socket.close(1008, 'Invalid clientId');
      return;
    }
    const { user: me, token } = session;
    let pong = true;
    const connection = {
      kind: 'ws',
      clientId,
      send(value) {
        if (socket.readyState !== WebSocket.OPEN) return false;
        if (socket.bufferedAmount + Buffer.byteLength(value) > MAX_BUFFERED) {
          socket.terminate();
          return false;
        }
        socket.send(value, (error) => { if (error) socket.terminate(); });
        return true;
      },
      heartbeat() {
        // Terminating a socket with a missed pong lets its close handler update presence and counts.
        if (!pong) return socket.terminate();
        if (socket.readyState === WebSocket.OPEN) {
          pong = false;
          socket.ping();
        }
      },
      onClose: (callback) => socket.once('close', callback),
      endSession: () => socket.close(4001, 'Session ended'),
      close: () => socket.terminate(),
    };
    const reply = (value) => connection.send(JSON.stringify(value));
    socket.on('pong', () => { pong = true; });
    socket.on('message', (raw, isBinary) => {
      if (socket.readyState !== WebSocket.OPEN || stopping) return;
      try {
        if (!db.userFromToken(token)) return connection.endSession();
        if (isBinary) throw new ClientError(400, 'Use WebSocket text frames');
        const frame = jsonObject(raw.toString('utf8'));
        if (frame.type === 'message') handleMessage(me, frame.payload, 'ws', reply, connection);
        else if (frame.type === 'receipt') {
          const { requestId } = frame;
          if (requestId !== undefined) db.validateId(requestId, 'requestId');
          reply({ type: 'receiptAck', requestId, ...handleReceipt(me, frame) });
        } else if (frame.type === 'ping') {
          const { requestId } = frame;
          db.validateId(requestId, 'requestId');
          reply({ type: 'pong', requestId });
        } else if (frame.type === 'signal') relaySignal(me, frame);
        else throw new ClientError(400, 'Unknown frame type');
      } catch (error) {
        if (error instanceof ClientError) return reply({ type: 'error', message: error.message });
        console.error('Chat frame failed', error.code || error.name);
        reply({ type: 'error', message: 'Server error' });
      }
    });
    try {
      // A new connection from this page replaces any half-open connection
      // left behind under the same authenticated session.
      if (clientId !== null) {
        for (const previous of connectionsByToken.get(token) || []) {
          if (previous.kind === 'ws' && previous.clientId === clientId) previous.close();
        }
      }
      attach(session, connection);
    } catch (error) {
      console.error('Could not register chat socket', error.code || error.name);
      connection.close();
    }
  }

  function onUpgrade(req, socket, head) {
    socket.on('error', () => socket.destroy());
    try {
      const url = requestUrl(req);
      if (url.pathname !== '/ws') throw new ClientError(404, 'Not found');
      checkOrigin(req);
      if (stopping || counts.total >= MAX_CONNECTIONS) throw new ClientError(503, 'Chat connection unavailable');
      wss.handleUpgrade(req, socket, head, (websocket) => openWebSocket(websocket, req, url));
    } catch (error) {
      if (!(error instanceof ClientError)) console.error('WebSocket upgrade failed', error.code || error.name);
      const status = error instanceof ClientError ? error.status : 500;
      socket.end('HTTP/1.1 ' + status + ' ' + http.STATUS_CODES[status] + '\r\nConnection: close\r\n\r\n');
    }
  }

  function listen(server, listenPort) {
    servers.push(server);
    server.on('upgrade', onUpgrade);
    server.on('connection', (socket) => {
      networkSockets.add(socket);
      socket.once('close', () => networkSockets.delete(socket));
    });
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(listenPort, host, () => {
        server.off('error', reject);
        server.on('error', (error) => console.error('Chat listener failed', error.code || error.name));
        resolve(server.address());
      });
    });
  }

  function stop() {
    stopping ??= Promise.resolve().then(async () => {
      for (const timer of heartbeatTimers) clearInterval(timer);
      const lastSeen = Date.now();
      for (const userId of connections.keys()) {
        try {
          db.setLastSeen(userId, lastSeen);
        } catch (error) {
          console.error('Could not update presence', error.code || error.name);
        }
      }
      const closed = new Promise((resolve) => wss.close(resolve));
      for (const socket of wss.clients) socket.terminate();
      const listeners = servers.filter((server) => server.listening).map((server) =>
        new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
      for (const socket of networkSockets) socket.destroy();
      try {
        await Promise.all([closed, ...listeners, Promise.allSettled(authRequests)]);
      } finally {
        db.close();
      }
    });
    return stopping;
  }

  try {
    const options = { headersTimeout: 10_000, requestTimeout: 20_000, connectionsCheckingInterval: 5_000 };
    const address = await listen(http.createServer(options, onHttp), port);
    if (tls) secureAddress = await listen(https.createServer({ ...options, ...tls }, onHttp), httpsPort);
    heartbeatTimers.push(setInterval(keepAlive, WS_HEARTBEAT_MS, 'ws'), setInterval(keepAlive, SSE_HEARTBEAT_MS, 'sse'));
    const hosts = host === '0.0.0.0' || host === '::' ? ['localhost', ...ips] : [host];
    return { address, secureAddress, hosts, database: db.DB_FILE, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

if (require.main === module) {
  start().then(({ address, secureAddress, hosts, database, stop }) => {
    console.log('Chat server running. Database: ' + database);
    for (const name of hosts) {
      const urlHost = name.includes(':') ? '[' + name + ']' : name;
      console.log('  http://' + urlHost + ':' + address.port);
      if (secureAddress) console.log('  https://' + urlHost + ':' + secureAddress.port);
    }
    function shutdown() {
      void stop().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
    }
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { start };

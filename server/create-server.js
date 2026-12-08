'use strict';

const http = require('node:http');
const https = require('node:https');
const { WebSocket, WebSocketServer } = require('ws');
const {
  MAX_REQUEST_BYTES, ProtocolError, invalid, validateId, objectWithKeys,
  validateSend, parseJson, readJson, getPage, socketOperation,
} = require('./protocol');
const { createConnections } = require('./connections');
const { createMetrics } = require('./metrics');
const { createMessagingService } = require('./messaging-service');

function sendJson(response, status, value) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(value));
}

function unauthorized() {
  return new ProtocolError(401, 'unauthorized', 'A valid session is required');
}

function sessionToken(request) {
  const authorization = request.headers.authorization;
  if (authorization !== undefined) {
    return /^Bearer ([^\s,]{1,2048})$/i.exec(authorization)?.[1];
  }
  const pairs = (request.headers.cookie || '').split(';');
  const session = pairs.map((pair) => pair.trim()).filter((pair) => pair.startsWith('session='));
  if (session.length !== 1) return undefined;
  const token = session[0].slice('session='.length);
  return /^[^\s,]{1,2048}$/.test(token) ? token : undefined;
}

function webSocketTransport(socket) {
  let pongReceived = true;
  socket.on('pong', () => { pongReceived = true; });

  function emit(event, data) {
    return new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 256 * 1024) {
        reject(new Error('WebSocket cannot accept more data'));
        return;
      }
      socket.send(JSON.stringify({ v: 1, event, ...data }), (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  return {
    kind: 'ws',
    emit,
    ready: (data) => emit('ready', data),
    deliver: (entry) => emit('message', { entry }),
    onClose: (callback) => socket.once('close', callback),
    close: () => socket.terminate(),
    alive() {
      if (!pongReceived || socket.readyState !== WebSocket.OPEN) return false;
      pongReceived = false;
      socket.ping();
      return true;
    },
  };
}

function sseTransport(response) {
  let pendingWrites = 0;
  let finishedWrites = 0;
  let lastBlockedAt;
  function write(frame) {
    return new Promise((resolve, reject) => {
      if (response.destroyed || response.writableEnded) {
        reject(new Error('SSE connection closed'));
        return;
      }
      pendingWrites += 1;
      response.write(frame, (error) => {
        pendingWrites -= 1;
        finishedWrites += 1;
        if (error) reject(error);
        else resolve();
      });
    });
  }
  function emit(event, data, id) {
    const fields = id === undefined ? '' : `id: ${id}\n`;
    return write(`${fields}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  return {
    kind: 'sse',
    ready: (data) => emit('ready', data),
    deliver: (entry) => emit('message', entry, entry.sequence),
    onClose: (callback) => response.once('close', callback),
    close: () => response.destroy(),
    alive() {
      if (response.destroyed || response.writableEnded) return false;
      const blocked = pendingWrites > 0 || response.writableNeedDrain;
      if (blocked && lastBlockedAt === finishedWrites) return false;
      lastBlockedAt = blocked ? finishedWrites : undefined;
      if (!blocked) void write(': heartbeat\n\n').catch(() => response.destroy());
      return true;
    },
  };
}

function createMessagingServer({
  mailbox, verifySession, userExists, groupMembers = () => null, handleApplication = () => false,
  host = '0.0.0.0', port = 3000, heartbeatMs = 15_000, tls, trustedOrigin,
  maxConnections = 128, onError = () => {},
}) {
  const wss = new WebSocketServer({
    noServer: true, maxPayload: MAX_REQUEST_BYTES, perMessageDeflate: false,
  });
  const metrics = createMetrics();
  const networkSockets = new Set();
  const connections = createConnections({ mailbox, metrics, reauthenticate: authenticate });
  const service = createMessagingService({
    mailbox, userExists, groupMembers, metrics, notify: connections.notify,
  });
  let startPromise;
  let stopPromise;
  let timer;
  let closing = false;

  function assertAvailable() {
    if (closing) throw new ProtocolError(503, 'server_closing', 'Server is stopping');
  }

  async function authenticate(token) {
    const result = token && await verifySession(token);
    const expiresAt = result?.expiresAt;
    if (!result || (expiresAt !== undefined && (!Number.isFinite(expiresAt) || expiresAt <= Date.now()))) {
      throw unauthorized();
    }
    return { userId: validateId(result.userId, 'userId'), expiresAt: expiresAt ?? Infinity };
  }

  async function requireCurrentSession(token, userId) {
    assertAvailable();
    const current = await authenticate(token);
    assertAvailable();
    if (current.userId !== userId) throw unauthorized();
  }

  function errorDetails(error) {
    if (error instanceof ProtocolError) {
      return { status: error.status, error: { code: error.code, message: error.message } };
    }
    onError(error);
    return { status: 500, error: { code: 'internal_error', message: 'Internal server error' } };
  }

  function requestUrl(request) {
    if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw invalid('Invalid path');
    return new URL(request.url, 'http://messaging.local');
  }

  function checkOrigin(request) {
    const origin = request.headers.origin;
    const allowed = trustedOrigin || `${tls ? 'https' : 'http'}://${request.headers.host}`;
    if (origin !== undefined && origin !== allowed) {
      throw new ProtocolError(403, 'forbidden_origin', 'Browser origin is not allowed');
    }
  }

  function requireMethod(request, response, method) {
    if (request.method !== method) {
      response.setHeader('Allow', method);
      throw new ProtocolError(405, 'method_not_allowed', `Use ${method}`);
    }
  }

  async function handleHttp(request, response) {
    const url = requestUrl(request);
    const path = url.pathname;
    if (path === '/health') {
      requireMethod(request, response, 'GET');
      assertAvailable();
      sendJson(response, 200, { status: 'ok' });
      return;
    }
    checkOrigin(request);
    assertAvailable();

    const ackPath = /^\/api\/v1\/messages\/([^/]+)\/ack$/.exec(path);
    const isSend = path === '/api/v1/messages';
    const isEvents = path === '/api/v1/events';
    const isHistory = path === '/api/v1/history';
    const isMetrics = path === '/api/v1/metrics';
    if (!ackPath && !isSend && !isEvents && !isHistory && !isMetrics) {
      if (await handleApplication(request, response, { url })) return;
      throw new ProtocolError(404, 'not_found', 'Endpoint unavailable');
    }

    requireMethod(request, response, ackPath || isSend ? 'POST' : 'GET');
    const token = sessionToken(request);
    const { userId, expiresAt } = await authenticate(token);
    assertAvailable();
    if (response.destroyed) return;

    if (isEvents) {
      const { after } = getPage(url.searchParams);
      if (connections.counts().total >= maxConnections) {
        throw new ProtocolError(503, 'capacity', 'Connection limit reached');
      }
      response.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      response.flushHeaders();
      await connections.open(sseTransport(response), { userId, expiresAt }, token, after);
    } else if (isSend) {
      const command = validateSend(await readJson(request));
      const checkSession = () => requireCurrentSession(token, userId);
      await checkSession();
      const receipt = await service.send(userId, command, 'post', checkSession);
      sendJson(response, receipt.duplicate ? 200 : 201, { receipt });
    } else if (ackPath) {
      const messageId = validateId(ackPath[1], 'messageId');
      objectWithKeys(await readJson(request), []);
      await requireCurrentSession(token, userId);
      sendJson(response, 200, { ack: service.acknowledge(userId, messageId) });
    } else if (isHistory) {
      sendJson(response, 200, service.history(userId, getPage(url.searchParams)));
    } else {
      sendJson(response, 200, metrics.snapshot(connections.counts()));
    }
  }

  function onHttp(request, response) {
    response.on('error', () => response.destroy());
    void handleHttp(request, response).catch((error) => {
      if (response.destroyed) return;
      const details = errorDetails(error);
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (!request.readableEnded && details.status >= 400) {
        response.setHeader('Connection', 'close');
        request.resume();
      }
      sendJson(response, details.status, { error: details.error });
    });
  }

  function attachSocket(socket, token, session, after) {
    const transport = webSocketTransport(socket);
    const { userId } = session;
    const checkSession = () => requireCurrentSession(token, userId);
    socket.on('error', () => transport.close());
    let commands = Promise.resolve();
    let queued = 0;
    socket.on('message', (bytes, binary) => {
      if (queued >= 64) {
        transport.close();
        return;
      }
      queued += 1;
      commands = commands.then(async () => {
        if (socket.readyState !== WebSocket.OPEN) return;
        let requestId;
        try {
          if (binary) throw invalid('Use WebSocket text frames');
          const value = parseJson(bytes.toString('utf8'));
          if (typeof value?.requestId === 'string' && value.requestId.length <= 128) {
            requestId = value.requestId;
          }
          const data = socketOperation(value);
          await checkSession();
          if (socket.readyState !== WebSocket.OPEN) return;

          switch (value.op) {
            case 'send':
              await transport.emit('accepted', { requestId, receipt: await service.send(userId, data, 'ws', checkSession) });
              break;
            case 'ack':
              await transport.emit('acked', { requestId, ack: service.acknowledge(userId, data) });
              break;
            case 'history':
              await transport.emit('history', { requestId, ...service.history(userId, data) });
              break;
            case 'ping':
              await transport.emit('pong', { requestId });
              break;
          }
        } catch (error) {
          const details = errorDetails(error);
          await transport.emit('error', { requestId, error: details.error });
          if (details.status === 401) transport.close();
        }
      }).catch(() => transport.close()).finally(() => { queued -= 1; });
    });
    void connections.open(transport, session, token, after);
  }

  async function upgrade(request, socket, head) {
    if (requestUrl(request).pathname !== '/ws') {
      throw new ProtocolError(404, 'not_found', 'Endpoint unavailable');
    }
    checkOrigin(request);
    assertAvailable();
    const { after } = getPage(requestUrl(request).searchParams);
    const token = sessionToken(request);
    const session = await authenticate(token);
    assertAvailable();
    if (socket.destroyed) return;
    if (connections.counts().total >= maxConnections) {
      throw new ProtocolError(503, 'capacity', 'Connection limit reached');
    }
    socket.setTimeout(0);
    wss.handleUpgrade(request, socket, head, (websocket) => {
      attachSocket(websocket, token, session, after);
    });
  }

  const options = { headersTimeout: 10_000, requestTimeout: 20_000, ...tls };
  const server = tls ? https.createServer(options, onHttp) : http.createServer(options, onHttp);
  server.on('connection', (socket) => {
    networkSockets.add(socket);
    socket.once('close', () => networkSockets.delete(socket));
  });
  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(10_000, () => socket.destroy());
    void upgrade(request, socket, head).catch((error) => {
      const { status, error: details } = errorDetails(error);
      if (socket.destroyed) return;
      const body = JSON.stringify({ error: details });
      socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\n` +
        `Content-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    });
  });

  function start() {
    if (closing) return Promise.reject(new Error('Create a new server after stopping'));
    if (!startPromise) {
      startPromise = new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.off('error', reject);
          server.on('error', onError);
          timer = setInterval(connections.heartbeat, heartbeatMs);
          resolve(server.address());
        });
      });
    }
    return startPromise;
  }

  function stop() {
    if (!stopPromise) {
      closing = true;
      stopPromise = (async () => {
        await startPromise?.catch(() => {});
        clearInterval(timer);
        connections.closeAll();
        wss.close();
        if (server.listening) {
          const closed = new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
          });
          for (const socket of networkSockets) socket.destroy();
          await closed;
        }
      })();
    }
    return stopPromise;
  }

  return { start, stop };
}

module.exports = { createMessagingServer };

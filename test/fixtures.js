'use strict';

const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { performance } = require('node:perf_hooks');
const WebSocket = require('ws');
const { createMailbox } = require('../server/mailbox');
const { createMessagingServer } = require('../server/create-server');

const DEFAULT_TIMEOUT_MS = 4000;

function sessionHeaders({ token, cookie, origin }) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = cookie;
  if (origin) headers.Origin = origin;
  return headers;
}

function createEventQueue(retain = () => true) {
  const events = [];
  const waiters = new Set();
  let failure;

  return {
    push(event, data, id) {
      const frame = { event, data, id, receivedAt: performance.now() };
      for (const waiter of waiters) {
        if (waiter.matches(frame)) {
          waiters.delete(waiter);
          clearTimeout(waiter.timer);
          waiter.resolve(frame);
          return;
        }
      }
      if (retain(frame)) events.push(frame);
    },
    next(matches, timeoutMs = DEFAULT_TIMEOUT_MS) {
      const index = events.findIndex(matches);
      if (index !== -1) return Promise.resolve(events.splice(index, 1)[0]);
      if (failure) return Promise.reject(failure);

      return new Promise((resolve, reject) => {
        const waiter = { matches, resolve, reject };
        waiter.timer = setTimeout(() => {
          waiters.delete(waiter);
          reject(new Error(`Timed out waiting for an event after ${timeoutMs} ms`));
        }, timeoutMs);
        waiters.add(waiter);
      });
    },
    fail(error) {
      failure ??= error;
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(failure);
      }
      waiters.clear();
    },
  };
}

async function openWebSocket(baseUrl, { token, cookie, origin, after = 0, retain, live = false } = {}) {
  const url = new URL('/ws', baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  if (!live) url.searchParams.set('after', after);
  const headers = sessionHeaders({ token, cookie, origin });
  const socket = new WebSocket(url, { headers, handshakeTimeout: DEFAULT_TIMEOUT_MS });
  const queue = createEventQueue(retain);
  const closed = new Promise(resolve => socket.once('close', resolve));
  if (live) socket.once('open', () => queue.push('ready', {}));

  socket.on('message', data => {
    try {
      const value = JSON.parse(data.toString('utf8'));
      if (live) queue.push(value.type, value.type === 'message' ? value.payload : value);
      else queue.push(value.event, value.event === 'message' ? value.entry : value);
    } catch (error) {
      queue.fail(error);
    }
  });
  socket.on('error', error => queue.fail(error));
  socket.on('close', () => queue.fail(new Error('WebSocket closed')));

  try {
    const ready = await queue.next(frame => frame.event === 'ready');
    return {
      socket,
      ready,
      closed,
      next: queue.next,
      request(op, body = {}, { requestId = randomUUID(), timeoutMs } = {}) {
        const accepts = live
          ? frame => (frame.event === 'ack' || frame.event === 'nack') && frame.data.messageId === body.payload?.messageId
          : frame => frame.data.requestId === requestId;
        const response = queue.next(accepts, timeoutMs);
        const request = live ? { type: op, ...body } : { ...body, v: 1, op, requestId };
        socket.send(JSON.stringify(request), error => {
          if (error) queue.fail(error);
        });
        return response;
      },
      async close(abrupt = false) {
        if (abrupt) socket.terminate();
        else socket.close();
        await closed;
      },
    };
  } catch (error) {
    socket.terminate();
    await closed;
    throw error;
  }
}

function readEventBlock(block, queue, live) {
  let event = 'message';
  let id;
  const data = [];
  for (const line of block.split(/\r?\n/u)) {
    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    const field = line.slice(0, separator);
    const rawValue = line.slice(separator + 1);
    const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue;
    if (field === 'event') event = value;
    if (field === 'id') id = value;
    if (field === 'data') data.push(value);
  }
  if (!data.length) return;
  const value = JSON.parse(data.join('\n'));
  if (live) queue.push(value.type, value.type === 'message' ? value.payload : value);
  else queue.push(event, value, id);
}

async function openEventStream(baseUrl, { token, cookie, origin, after = 0, lastEventId, retain, live = false } = {}) {
  const url = new URL(live ? '/sse' : '/api/v1/events', baseUrl);
  if (!live) url.searchParams.set('after', after);
  const headers = { Accept: 'text/event-stream', ...sessionHeaders({ token, cookie, origin }) };
  if (lastEventId !== undefined) headers['Last-Event-ID'] = String(lastEventId);
  const queue = createEventQueue(retain);
  const request = http.get(url, { headers }, response => {
    if (response.statusCode !== 200) {
      response.resume();
      queue.fail(new Error(`SSE HTTP ${response.statusCode}`));
      return;
    }
    if (live) queue.push('ready', {});

    let pending = '';
    response.setEncoding('utf8');
    response.on('data', chunk => {
      const blocks = (pending + chunk).split(/\r?\n\r?\n/u);
      pending = blocks.pop();
      try {
        for (const block of blocks) readEventBlock(block, queue, live);
      } catch (error) {
        queue.fail(error);
      }
    });
    response.on('error', error => queue.fail(error));
    response.on('end', () => queue.fail(new Error('Event stream ended')));
  });
  request.on('error', error => queue.fail(error));
  const closed = new Promise(resolve => request.once('close', resolve));
  request.on('close', () => queue.fail(new Error('Event stream closed')));

  try {
    const ready = await queue.next(frame => frame.event === 'ready');
    return {
      ready,
      closed,
      next: queue.next,
      async close() {
        request.destroy();
        await closed;
      },
    };
  } catch (error) {
    request.destroy();
    await closed;
    throw error;
  }
}

async function requestJson(baseUrl, path, { method = 'GET', token, cookie, origin, body, raw, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const headers = sessionHeaders({ token, cookie, origin });
  const content = raw ?? (body === undefined ? undefined : JSON.stringify(body));
  if (content !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(new URL(path, baseUrl), {
    method,
    body: content,
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return { status: response.status, data: await response.json() };
}

async function startFixture({ users = ['alice', 'bob', 'carol', 'mallory'], groups = { team: ['alice', 'bob', 'carol'] }, filename = ':memory:', ...options } = {}) {
  const mailbox = createMailbox(filename);
  const tokens = new Map(users.map(id => [id, `fixture-${randomUUID()}`]));
  const userByToken = new Map([...tokens].map(([id, token]) => [token, id]));
  const server = createMessagingServer({
    mailbox,
    verifySession(token) {
      const userId = userByToken.get(token);
      return userId ? { userId } : null;
    },
    userExists: id => tokens.has(id),
    groupMembers(id, senderId) {
      const members = Object.hasOwn(groups, id) ? groups[id] : undefined;
      return members?.includes(senderId) ? members : null;
    },
    host: '127.0.0.1',
    port: 0,
    ...options,
  });

  try {
    const { port } = await server.start();
    return {
      baseUrl: `http://127.0.0.1:${port}`,
      token: id => tokens.get(id),
      async stop() {
        try {
          await server.stop();
        } finally {
          mailbox.close();
        }
      },
    };
  } catch (error) {
    mailbox.close();
    throw error;
  }
}

module.exports = { DEFAULT_TIMEOUT_MS, openEventStream, openWebSocket, requestJson, startFixture };

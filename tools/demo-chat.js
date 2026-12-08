'use strict';

const sessionForm = document.getElementById('session-form');
const tokenInput = document.getElementById('token');
const signInButton = sessionForm.querySelector('button[type="submit"]');
const transport = document.getElementById('transport');
const connectionButton = document.getElementById('connection-toggle');
const status = document.getElementById('status');
const identity = document.getElementById('identity');
const messages = document.getElementById('messages');
const messageForm = document.getElementById('message-form');
const recipient = document.getElementById('recipient');
const messageInput = document.getElementById('message');
const sendButton = document.getElementById('send');

let userId;
let lastSequence = 0;
let connection;
let signingIn = false;
let draft;

function updateControls() {
  tokenInput.disabled = signingIn;
  signInButton.disabled = signingIn || Boolean(connection?.pending);
  transport.disabled = signingIn;
  connectionButton.disabled = signingIn || !userId;
  connectionButton.textContent = connection ? 'Disconnect' : 'Reconnect';
  recipient.disabled = !connection?.ready;
  messageInput.disabled = !connection?.ready;
  sendButton.disabled = !connection?.ready || Boolean(connection.pending);
}

function disconnect() {
  const previous = connection;
  connection = undefined;
  previous?.stream.close();
  previous?.pending?.controller?.abort();
  updateControls();
}

function connectionFailed(active, reason) {
  if (connection !== active) return;
  disconnect();
  status.textContent = reason;
}

function displayEntry(entry) {
  if (!Number.isSafeInteger(entry?.sequence) || entry.sequence <= lastSequence || !entry.message) return;

  const message = entry.message;
  const outgoing = message.senderId === userId;
  const sender = outgoing ? 'You' : message.senderId;
  const target = message.to.kind === 'user' && message.to.id === userId ? 'You' : message.to.id;
  const item = document.createElement('li');
  if (outgoing) item.className = 'outgoing';
  const label = document.createElement('strong');
  label.textContent = `${sender} → ${target}`;
  const text = document.createElement('p');
  text.textContent = message.payload.kind === 'text' ? message.payload.text : 'Encrypted message';
  item.append(label, text);

  const atBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 40;
  messages.append(item);
  lastSequence = entry.sequence;
  if (atBottom) messages.scrollTop = messages.scrollHeight;
}

function finishSend(active, command, error) {
  if (connection !== active || active.pending?.command !== command) return;
  active.pending = undefined;
  if (!error) {
    draft = undefined;
    if (messageInput.value === command.payload.text && recipient.value === command.to.id) {
      messageInput.value = '';
    }
  }
  status.textContent = error || `Message sent via ${active.label}.`;
  updateControls();
}

function readFrame(active, event, sseEvent) {
  if (connection !== active) return;
  let data;
  try {
    data = JSON.parse(event.data);
  } catch {
    connectionFailed(active, 'The server sent invalid data. Reconnect to try again.');
    return;
  }

  switch (sseEvent ?? data.event) {
    case 'ready':
      if (data.userId !== userId) {
        connectionFailed(active, 'The browser session changed. Sign in again.');
        return;
      }
      active.ready = true;
      status.textContent = `Connected via ${active.label}.`;
      updateControls();
      break;
    case 'message':
      if (active.ready) displayEntry(sseEvent ? data : data.entry);
      break;
    case 'accepted':
    case 'error': {
      const command = active.pending?.command;
      if (command && data.requestId === command.clientMessageId) {
        const error = data.event === 'error' ? data.error?.message || 'Send failed.' : undefined;
        finishSend(active, command, error);
      }
      break;
    }
  }
}

function connect() {
  const mode = transport.value;
  const label = mode === 'ws' ? 'WebSocket' : 'POST/SSE';
  const socketProtocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let stream;
  try {
    stream = mode === 'ws'
      ? new WebSocket(`${socketProtocol}//${location.host}/ws?after=${lastSequence}`)
      : new EventSource(`/api/v1/events?after=${lastSequence}`);
  } catch {
    status.textContent = `Could not open ${label}. Reconnect to try again.`;
    return;
  }

  const active = { mode, label, stream, ready: false };
  connection = active;
  const onFailure = () => connectionFailed(active, 'Connection closed. Reconnect or sign in with a fresh token.');
  stream.addEventListener('error', onFailure);
  if (mode === 'ws') {
    stream.addEventListener('message', (event) => readFrame(active, event));
    stream.addEventListener('close', onFailure);
  } else {
    stream.addEventListener('ready', (event) => readFrame(active, event, 'ready'));
    stream.addEventListener('message', (event) => readFrame(active, event, 'message'));
  }
  status.textContent = `Connecting via ${label}…`;
  updateControls();
}

sessionForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = tokenInput.value.trim();
  if (signingIn || connection?.pending || !token) return;

  signingIn = true;
  disconnect();
  status.textContent = 'Signing in…';
  try {
    const response = await fetch('/demo/session', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    const nextUser = response.headers.get('X-Demo-User');
    if (response.status !== 204 || !nextUser) {
      status.textContent = response.status === 401
        ? 'That fixture token is invalid or expired.'
        : 'Sign-in failed. Try again.';
      return;
    }
    if (userId !== nextUser) {
      lastSequence = 0;
      draft = undefined;
      messageInput.value = '';
      messages.replaceChildren();
    }
    userId = nextUser;
    tokenInput.value = '';
    identity.textContent = `Signed in as ${userId}`;
    connect();
  } catch {
    status.textContent = 'Sign-in failed. Check the connection and try again.';
  } finally {
    signingIn = false;
    updateControls();
  }
});

connectionButton.addEventListener('click', () => {
  if (connection) {
    disconnect();
    status.textContent = 'Disconnected. Reconnect to receive missed messages.';
  } else {
    connect();
  }
});

transport.addEventListener('change', () => {
  if (!connection) return;
  disconnect();
  connect();
});

messageForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const active = connection;
  const text = messageInput.value;
  if (!active?.ready || active.pending || !text.trim()) return;
  if (new TextEncoder().encode(text).length > 8192) {
    status.textContent = 'That message exceeds the 8 KiB limit.';
    return;
  }

  const id = recipient.value;
  if (draft?.payload.text !== text || draft.to.id !== id) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    draft = {
      clientMessageId: Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''),
      to: { kind: id === 'team' ? 'group' : 'user', id },
      payload: { kind: 'text', text },
    };
  }
  const command = draft;
  active.pending = { command };
  status.textContent = 'Sending…';
  updateControls();

  try {
    if (active.mode === 'ws') {
      active.stream.send(JSON.stringify({ v: 1, op: 'send', requestId: command.clientMessageId, ...command }));
      return;
    }
    const controller = new AbortController();
    active.pending.controller = controller;
    const response = await fetch('/api/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
      signal: controller.signal,
    });
    const { error } = await response.json();
    finishSend(active, command, response.ok ? undefined : error?.message || 'Send failed.');
  } catch {
    finishSend(active, command, 'Send failed. Reconnect if needed, then try again.');
  }
});

updateControls();

/**
 * connection.js — the native app's messaging "brain" (WebSocket, Protocol 1).
 *
 * Same behaviour as the web app's messaging.js, written for React Native:
 *   - one WebSocket to ws://<server>/ws?token=…, reconnect with back-off 0.5 s → 8 s
 *   - OUTBOX: a message stays saved on the phone until the server acks it
 *     → no loss when the Wi-Fi drops, even if the app is closed
 *   - same messageId on every resend → the server never stores it twice
 *   - every time we are online again: reload chats + users, fetch missed messages
 *   - receipts: 'delivered' for everything that reached this phone,
 *     'read' for the chat that is open while the app is in the foreground
 *   - presence frames → "online" / "last seen"
 */

import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api, getBaseUrl, getToken } from './api';
import { recordRtt } from './metrics';
import {
  state, subscribe, notify, addMessage, applyReceipt, setUsers, setPresence,
  upsertConversation, setConnection, setOutboxCount, setPinLocal,
} from './store';

const ACK_TIMEOUT_MS = 5000;
const RETRY_EVERY_MS = 3000;

let socket = null;
let stopped = true;
let retryDelay = 500;
let reconnectTimer = null;
let flushTimer = null;
let outbox = [];
let flushing = false;
let appActive = AppState.currentState === 'active';
const waitingAcks = new Map(); // messageId → { resolve, reject, timer }
const receiptsInFlight = new Set();
let unsubscribers = [];

const outboxKey = () => `outbox_${state.me?.id}`;

/* ---------------- start / stop ---------------- */

export async function startConnection() {
  stopped = false;
  try {
    outbox = JSON.parse(await AsyncStorage.getItem(outboxKey())) || [];
  } catch {
    outbox = [];
  }
  outbox.forEach((m) => addMessage({ ...m, status: 'pending' }));
  setOutboxCount(outbox.length);

  const appState = AppState.addEventListener('change', (s) => {
    appActive = s === 'active';
    if (appActive && !socket) connect(); // back from background → reconnect now
    notify(); // may make messages "read"
  });
  unsubscribers = [() => appState.remove(), subscribe(sendDueReceipts)];
  flushTimer = setInterval(flushOutbox, RETRY_EVERY_MS);
  connect();
}

export function stopConnection() {
  stopped = true;
  clearTimeout(reconnectTimer);
  clearInterval(flushTimer);
  unsubscribers.forEach((fn) => fn());
  unsubscribers = [];
  receiptsInFlight.clear();
  failAllWaiting('Stopped');
  socket?.close();
  socket = null;
  setConnection('offline');
}

/* ---------------- the WebSocket ---------------- */

function connect() {
  if (stopped) return;
  clearTimeout(reconnectTimer);
  setConnection('connecting');
  const url = `${getBaseUrl().replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(getToken())}`;
  const ws = new WebSocket(url);
  socket = ws;

  ws.onopen = () => {
    if (socket !== ws) return;
    retryDelay = 500;
    setConnection('online');
    onOnline();
  };
  ws.onmessage = (e) => {
    let frame;
    try {
      frame = JSON.parse(e.data);
    } catch {
      return;
    }
    handleFrame(frame);
  };
  ws.onerror = () => {}; // onclose follows
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    failAllWaiting('Connection lost'); // those messages stay in the outbox → resent later
    setConnection('offline');
    if (!stopped) {
      reconnectTimer = setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 8000);
    }
  };
}

const isOnline = () => socket?.readyState === WebSocket.OPEN;

function sendFrame(frame) {
  if (!isOnline()) return false;
  socket.send(JSON.stringify(frame));
  return true;
}

async function onOnline() {
  try {
    const [conversations, users, missed] = await Promise.all([
      api.conversations(), api.users(), api.missed(state.lastServerTime),
    ]);
    conversations.forEach(upsertConversation);
    setUsers(users);
    missed.forEach((m) => addMessage({ ...m, status: 'sent' }, { fromOthers: true }));
  } catch (err) {
    console.warn('sync failed', err.message);
  }
  flushOutbox();
}

/* ---------------- receiving ---------------- */

function handleFrame(frame) {
  switch (frame.type) {
    case 'ack':
    case 'nack': {
      const waiting = waitingAcks.get(frame.messageId);
      if (!waiting) return;
      clearTimeout(waiting.timer);
      waitingAcks.delete(frame.messageId);
      if (frame.type === 'ack') waiting.resolve(frame);
      else {
        const err = new Error(frame.error || 'Refused');
        err.permanent = true;
        waiting.reject(err);
      }
      return;
    }
    case 'message':
      if (!state.conversations.has(frame.payload.conversationId)) api.conversations().then((l) => l.forEach(upsertConversation)).catch(() => {});
      addMessage({ ...frame.payload, status: 'sent' }, { fromOthers: true });
      return;
    case 'conversation':
      upsertConversation(frame.payload);
      return;
    case 'receipt':
      applyReceipt(frame);
      return;
    case 'presence':
      setPresence(frame);
      return;
    case 'pin':
      setPinLocal(frame.conversationId, frame.pinnedAt); // pinned on my other device
      return;
    case 'user':
      state.users.set(frame.payload.id, frame.payload);
      notify();
      return;
    default:
      // 'signal' (P2P is a web-app feature) and anything new: ignored
  }
}

/* ---------------- sending ---------------- */

const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0;
  return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
});

export function sendText(conversationId, raw) {
  const text = raw.trim();
  if (!text) return;
  const message = {
    messageId: uuid(),
    conversationId,
    senderId: state.me.id,
    senderName: state.me.displayName,
    text,
    encrypted: false, // end-to-end encryption is implemented in the web app only
    nonce: null,
    sentAt: Date.now(),
    serverTime: null,
    status: 'pending',
  };
  addMessage(message);
  outbox.push(message);
  saveOutbox();
  flushOutbox();
}

function waitForAck(messageId) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waitingAcks.delete(messageId);
      reject(new Error('No ack (timeout)'));
    }, ACK_TIMEOUT_MS);
    waitingAcks.set(messageId, { resolve, reject, timer });
  });
}

function failAllWaiting(reason) {
  for (const [, w] of waitingAcks) {
    clearTimeout(w.timer);
    w.reject(new Error(reason));
  }
  waitingAcks.clear();
}

async function flushOutbox() {
  if (flushing || !isOnline() || outbox.length === 0) return;
  flushing = true;
  try {
    while (outbox.length && isOnline()) {
      const msg = outbox[0];
      const { messageId, conversationId, senderId, senderName, text, encrypted, nonce, sentAt } = msg;
      const started = performance.now();
      try {
        const ack = waitForAck(messageId);
        sendFrame({ type: 'message', payload: { messageId, conversationId, senderId, senderName, text, encrypted, nonce, sentAt } });
        const { serverTime } = await ack;
        recordRtt({
          chatType: state.conversations.get(conversationId)?.type || 'unknown',
          encrypted,
          rttMs: performance.now() - started,
        });
        outbox.shift();
        addMessage({ ...msg, serverTime, status: 'sent' });
      } catch (err) {
        if (!err.permanent) break; // temporary → keep it, retry later
        outbox.shift();
        addMessage({ ...msg, status: 'failed' });
      } finally {
        saveOutbox();
      }
    }
  } finally {
    flushing = false;
  }
}

function saveOutbox() {
  setOutboxCount(outbox.length);
  AsyncStorage.setItem(outboxKey(), JSON.stringify(outbox)).catch(() => {});
}

/* ---------------- receipts ---------------- */

function sendDueReceipts() {
  const me = state.me?.id;
  if (!me || !isOnline()) return;
  const seeing = appActive ? state.activeConversationId : null;
  for (const [conversationId, box] of state.messages) {
    const due = { delivered: [], read: [] };
    for (const m of box.values()) {
      if (m.senderId === me || m.serverTime == null) continue;
      const status = conversationId === seeing && !m.readBy?.includes(me) ? 'read'
        : !m.deliveredTo?.includes(me) && !m.readBy?.includes(me) ? 'delivered' : null;
      if (status && !receiptsInFlight.has(`${status}:${m.messageId}`)) due[status].push(m.messageId);
    }
    for (const status of ['delivered', 'read']) {
      const messageIds = due[status];
      if (!messageIds.length) continue;
      if (sendFrame({ type: 'receipt', status, conversationId, messageIds })) {
        messageIds.forEach((id) => receiptsInFlight.add(`${status}:${id}`));
        applyReceipt({ conversationId, messageIds, userId: me, status });
        setTimeout(() => messageIds.forEach((id) => receiptsInFlight.delete(`${status}:${id}`)), 5000);
      }
    }
  }
}

/** Pin / unpin a chat (max 3). Shown at once; undone if the server refuses. Returns an error message or null. */
export async function setChatPinned(conversationId, pinned) {
  const before = state.pins.get(conversationId) ?? null;
  setPinLocal(conversationId, pinned ? before || Date.now() : null);
  try {
    const { pinnedAt } = await api.setPinned(conversationId, pinned);
    setPinLocal(conversationId, pinnedAt);
    return null;
  } catch (err) {
    setPinLocal(conversationId, before);
    return err.message;
  }
}

/** Load one chat's full history from the server (persistent database). */
export async function loadHistory(conversationId) {
  const history = await api.messages(conversationId);
  history.forEach((m) => addMessage({ ...m, status: 'sent' }));
}

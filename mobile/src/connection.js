/** Native WebSocket session, durable outbox, and catch-up after a disconnect. */

import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { randomUUID } from 'expo-crypto';
import { api, getBaseUrl, getToken } from './api.js';
import { recordRtt } from './metrics.js';
import { encryptContent } from './secrets.js';
import {
  state, subscribe, notify, addMessage, applyReceipt, setUsers, setPresence,
  upsertConversation, setConnection, setOutboxCount, setPinLocal,
} from './store.js';

const ACK_TIMEOUT_MS = 5000;
const MAINTENANCE_MS = 3000;
const MAX_RECEIPT_IDS = 1000;
const MAX_TEXT = 20_000;
// Match server/src/db.js: up to 3 UTF-8 bytes per UTF-16 code unit,
// plus 16 bytes of secretbox overhead, then Base64 encoding.
const MAX_ENCRYPTED_TEXT = 4 * Math.ceil((MAX_TEXT * 3 + 16) / 3);
const MAX_VOICE = 1500 * 1024;

let current = null;

export async function startConnection(onExpired) {
  stopConnection();
  const { id } = state.me;
  const session = {
    id, onExpired, token: getToken(), baseUrl: getBaseUrl(),
    prefix: `outbox_v2:${getBaseUrl()}:${id}:`, outbox: [],
    appActive: AppState.currentState === 'active', retryDelay: 500,
    syncCursor: 0, needsSync: true, syncSocket: null,
    ready: false, receiptsInFlight: new Map(), attempted: new Set(), sent: new Set(),
  };
  current = session;
  const appState = AppState.addEventListener('change', (next) => {
    session.appActive = next === 'active';
    if (session.appActive) {
      if (!session.socket) connect(session);
      else maintain(session);
    }
  });
  const unsubscribe = subscribe(() => sendDueReceipts(session));
  session.cleanup = () => { appState.remove(); unsubscribe(); };
  session.interval = setInterval(() => maintain(session), MAINTENANCE_MS);
  await restoreOutbox(session);
  if (current === session) connect(session);
}

async function restoreOutbox(session) {
  if (session.ready || session.restoring) return;
  session.restoring = true;
  try {
    // Migrate the old per-account list before using per-message keys.
    const legacyKey = `outbox_${session.id}`;
    const legacy = JSON.parse(await AsyncStorage.getItem(legacyKey)) || [];
    if (legacy.length) {
      await Promise.all(legacy.map((message) => AsyncStorage.setItem(
        `${session.prefix}${message.messageId}`, JSON.stringify(message),
      )));
      await AsyncStorage.removeItem(legacyKey);
    }
    const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(session.prefix));
    const entries = keys.length ? await AsyncStorage.multiGet(keys) : [];
    if (current !== session) return;
    session.outbox = entries.flatMap(([, value]) => value ? [JSON.parse(value)] : [])
      .sort((a, b) => a.sentAt - b.sentAt);
    for (const message of session.outbox) {
      session.attempted.add(message.messageId);
      addMessage({ ...message, status: 'pending' });
    }
    session.ready = true;
    setOutboxCount(session.outbox.length);
  } catch {
    // The timer retries. New sends show a storage error until the saved queue can be restored.
  } finally {
    session.restoring = false;
  }
}

export function stopConnection() {
  const session = current;
  if (!session) return;
  current = null;
  clearTimeout(session.reconnect);
  clearTimeout(session.openDeadline);
  clearInterval(session.interval);
  session.cleanup();
  session.waiting?.finish(new Error('Session ended'));
  if (session.socket) session.socket.close();
  setConnection('offline');
}

function connect(session) {
  if (current !== session || session.socket) return;
  clearTimeout(session.reconnect);
  setConnection('connecting');
  const url = `${session.baseUrl.replace(/^http/, 'ws')}/ws`;
  const ws = new WebSocket(url, null, { headers: { Authorization: `Bearer ${session.token}` } });
  session.socket = ws;

  const isCurrentSocket = () => current === session && session.socket === ws;
  function disconnected(code) {
    if (!isCurrentSocket()) return;
    clearTimeout(session.openDeadline);
    session.socket = null;
    session.waiting?.finish(new Error('Connection lost'));
    session.receiptsInFlight.clear();
    setConnection('offline');
    if (code === 4001) return expire(session);
    void verifySession(session);
    session.reconnect = setTimeout(() => connect(session), session.retryDelay);
    session.retryDelay = Math.min(session.retryDelay * 2, 8000);
  }

  session.openDeadline = setTimeout(() => { disconnected(); ws.close(); }, 8000);
  ws.onopen = () => {
    if (!isCurrentSocket()) return ws.close();
    clearTimeout(session.openDeadline);
    session.retryDelay = 500;
    session.needsSync = true;
    setConnection('online');
    maintain(session);
  };
  ws.onmessage = (event) => {
    if (!isCurrentSocket()) return;
    let frame;
    try { frame = JSON.parse(event.data); } catch { return; }
    if (frame && typeof frame === 'object') handleFrame(session, frame);
  };
  ws.onclose = (event) => disconnected(event.code);
}

async function verifySession(session) {
  if (session.checkingAuth) return;
  session.checkingAuth = true;
  try {
    await api.me();
  } catch (error) {
    if (error.status === 401) expire(session);
  } finally {
    session.checkingAuth = false;
  }
}

function expire(session) {
  if (current !== session) return;
  stopConnection();
  session.onExpired?.();
}

function isOnline(session) {
  return current === session && session.socket?.readyState === WebSocket.OPEN;
}

function sendFrame(session, frame) {
  if (!isOnline(session)) return false;
  try {
    session.socket.send(JSON.stringify(frame));
    return true;
  } catch {
    return false;
  }
}

function maintain(session) {
  if (current !== session) return;
  if (!session.ready && !session.restoring) {
    void restoreOutbox(session).then(() => flushOutbox(session));
  }
  if (!isOnline(session)) return;
  void sync(session);
  void flushOutbox(session);
  sendDueReceipts(session);
}

async function sync(session) {
  const ws = session.socket;
  if (!session.needsSync || session.syncSocket === ws) return;
  session.syncSocket = ws;
  const cursor = session.syncCursor;
  try {
    const [conversations, users, missed] = await Promise.all([
      api.conversations(), api.users(), api.missed(cursor),
    ]);
    if (!isOnline(session) || session.socket !== ws) return;
    conversations.forEach(upsertConversation);
    setUsers(users);
    let nextCursor = cursor;
    for (const message of missed) {
      addMessage({ ...message, status: 'sent' }, arrival(session, session.synced));
      nextCursor = Math.max(nextCursor, message.serverTime || 0, message.receiptTime || 0);
    }
    // Advance only after applying the whole response. A live frame cannot skip an older row.
    session.syncCursor = nextCursor;
    session.synced = true;
    session.needsSync = false;
  } catch (error) {
    if (error.status === 401) expire(session);
  } finally {
    if (session.syncSocket === ws) session.syncSocket = null;
  }
}

function arrival(session, fromOthers = true) {
  return { fromOthers, viewing: session.appActive ? state.activeConversationId : null };
}

function handleFrame(session, frame) {
  switch (frame.type) {
    case 'ack':
    case 'nack': {
      if (session.waiting?.id !== frame.messageId) return;
      if (frame.type === 'ack') session.waiting.finish(null, frame);
      else {
        const error = new Error(frame.error || 'The server refused this message.');
        error.permanent = !frame.retryable;
        session.waiting.finish(error);
      }
      break;
    }
    case 'message':
      if (!state.conversations.has(frame.payload.conversationId)) void refreshConversations(session);
      addMessage({ ...frame.payload, status: 'sent' }, arrival(session));
      break;
    case 'conversation':
      upsertConversation(frame.payload);
      break;
    case 'receipt':
    case 'receiptAck': {
      const userId = frame.type === 'receiptAck' ? session.id : frame.userId;
      if (userId === session.id) {
        for (const id of frame.messageIds) {
          session.receiptsInFlight.delete(`delivered:${id}`);
          if (frame.status === 'read') session.receiptsInFlight.delete(`read:${id}`);
        }
      }
      if (applyReceipt({ ...frame, userId }) < frame.messageIds.length) {
        session.needsSync = true;
      }
      break;
    }
    case 'presence':
      setPresence(frame);
      break;
    case 'pin':
      setPinLocal(frame.conversationId, frame.pinnedAt);
      break;
    case 'user':
      state.users.set(frame.payload.id, frame.payload);
      notify();
      break;
  }
}

async function refreshConversations(session) {
  try {
    const conversations = await api.conversations();
    if (current === session) conversations.forEach(upsertConversation);
  } catch (error) {
    if (error.status === 401) expire(session);
  }
}

export async function sendText(conversationId, text) {
  if (!text.trim()) return;
  if (text.length > MAX_TEXT) throw new Error('Message is too long.');
  await enqueue(conversationId, text, {});
}

export async function sendVoice(conversationId, { base64, mime, durationMs }) {
  await enqueue(conversationId, base64, { kind: 'voice', mime, durationMs });
}

async function enqueue(conversationId, content, extra) {
  const session = current;
  if (!session?.ready) throw new Error('The saved outbox is unavailable. Try again in a moment.');
  const messageId = randomUUID();
  const sentAt = Date.now();
  const payload = await encryptContent(conversationId, content);
  const textLimit = payload.encrypted ? MAX_ENCRYPTED_TEXT : MAX_TEXT;
  const limit = extra.kind === 'voice' ? MAX_VOICE : textLimit;
  if (payload.text.length > limit) throw new Error('This message is too large to send.');
  if (current !== session) return;
  const message = {
    messageId, conversationId, senderId: session.id, senderName: state.me.displayName,
    ...payload, ...extra, sentAt, serverTime: null, status: 'pending',
  };
  try {
    await AsyncStorage.setItem(`${session.prefix}${messageId}`, JSON.stringify(message));
  } catch {
    throw new Error('Could not save the message to the outbox. Free device storage and try again.');
  }
  if (current !== session) return;
  session.outbox.push(message);
  addMessage(message);
  setOutboxCount(session.outbox.length);
  void flushOutbox(session);
}

function sendAndWait(session, message) {
  return new Promise((resolve, reject) => {
    const finish = (error, ack) => {
      clearTimeout(timer);
      session.waiting = null;
      if (error) reject(error);
      else resolve(ack);
    };
    const timer = setTimeout(() => finish(new Error('No server acknowledgement')), ACK_TIMEOUT_MS);
    session.waiting = { id: message.messageId, finish };
    if (!sendFrame(session, { type: 'message', payload: message })) finish(new Error('Connection lost'));
  });
}

async function flushOutbox(session) {
  if (session.flushing || !session.ready || !session.outbox.length || !isOnline(session)) return;
  session.flushing = true;
  try {
    while (session.outbox.length && isOnline(session)) {
      const message = session.outbox[0];
      const { messageId, conversationId, encrypted, status, serverTime, ...fields } = message;
      if (!session.sent.has(messageId)) {
        const firstAttempt = !session.attempted.has(messageId);
        session.attempted.add(messageId);
        const started = performance.now();
        try {
          const ack = await sendAndWait(session, { ...fields, messageId, conversationId, encrypted });
          if (current !== session) return;
          addMessage({ ...message, serverTime: ack.serverTime, status: 'sent' });
          if (firstAttempt && !ack.duplicate) {
            recordRtt({ chatType: state.conversations.get(conversationId)?.type || 'unknown',
              encrypted, rttMs: performance.now() - started });
          }
        } catch (error) {
          if (current !== session || !error.permanent) return;
          addMessage({ ...message, status: 'failed', error: error.message });
        }
        session.sent.add(messageId);
      }
      try {
        await AsyncStorage.removeItem(`${session.prefix}${messageId}`);
      } catch {
        return; // Retry removal without retransmitting a message already settled in this session.
      }
      session.outbox.shift();
      session.attempted.delete(messageId);
      session.sent.delete(messageId);
      if (current === session) setOutboxCount(session.outbox.length);
    }
  } finally {
    session.flushing = false;
  }
}

function sendDueReceipts(session) {
  if (!isOnline(session)) return;
  const seeing = session.appActive ? state.activeConversationId : null;
  const now = Date.now();
  for (const [key, expires] of session.receiptsInFlight) {
    if (expires <= now) session.receiptsInFlight.delete(key);
  }
  for (const [conversationId, box] of state.messages) {
    const due = { delivered: [], read: [] };
    for (const message of box.values()) {
      if (message.senderId === session.id || message.serverTime == null) continue;
      const status = conversationId === seeing && !message.readBy?.includes(session.id) ? 'read'
        : !message.deliveredTo?.includes(session.id) && !message.readBy?.includes(session.id) ? 'delivered' : null;
      if (status && !session.receiptsInFlight.has(`${status}:${message.messageId}`)) {
        due[status].push(message.messageId);
      }
    }
    for (const [status, ids] of Object.entries(due)) {
      for (let offset = 0; offset < ids.length; offset += MAX_RECEIPT_IDS) {
        const messageIds = ids.slice(offset, offset + MAX_RECEIPT_IDS);
        if (!sendFrame(session, { type: 'receipt', status, conversationId, messageIds })) return;
        for (const id of messageIds) session.receiptsInFlight.set(`${status}:${id}`, now + ACK_TIMEOUT_MS);
      }
    }
  }
}

export async function setChatPinned(conversationId, pinned) {
  const session = current;
  const before = state.pins.get(conversationId) ?? null;
  setPinLocal(conversationId, pinned ? before || Date.now() : null);
  try {
    const { pinnedAt } = await api.setPinned(conversationId, pinned);
    if (current === session) setPinLocal(conversationId, pinnedAt);
    return null;
  } catch (error) {
    if (current === session) setPinLocal(conversationId, before);
    if (error.status === 401) expire(session);
    return error.message;
  }
}

export async function loadHistory(conversationId) {
  const session = current;
  try {
    const history = await api.messages(conversationId);
    if (current === session) history.forEach((message) => addMessage({ ...message, status: 'sent' }));
  } catch (error) {
    if (error.status === 401) expire(session);
    throw error;
  }
}

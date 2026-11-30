/**
 * messaging.js — the "brain" between the screen and the network.
 *
 * Jobs:
 *   1. Open the connection with the chosen protocol (WebSocket or SSE),
 *      and switch protocol when the user asks.
 *   2. SEND: build the message, encrypt it if the chat has a secret,
 *      put it in the OUTBOX, and send the outbox in order.
 *      A message leaves the outbox ONLY when the server acks it.
 *      → if the Wi-Fi drops, nothing is lost; it is sent on reconnect.
 *   3. RECEIVE: put pushed messages in the store.
 *   4. RECONNECT: every time we become 'online', ask the server
 *      "what did I miss since serverTime X?" and then flush the outbox.
 *   5. PRESENCE: the server pushes { type:'presence', userId, online, lastSeen }
 *      whenever someone connects or disconnects (WhatsApp "last seen").
 *   6. RECEIPTS (WhatsApp ticks): tell the server "delivered" for every
 *      message from others that reached this phone, and "read" for the
 *      ones in the chat that is open on screen.
 *
 * Message fields (agreed with Person B and C, see API-CONTRACT.md):
 *   messageId, conversationId, senderId, senderName,
 *   text, encrypted, nonce, sentAt, serverTime
 * plus `deliveredTo` / `readBy` (userIds), filled by the server from receipts.
 * The field `status` ('pending' | 'sent' | 'failed') exists only on the phone.
 */

import { CONFIG } from './config.js';
import { api, getToken } from './api.js';
import { createTransport } from './transport/transport.js';
import { e2e } from './e2e.js';
import { metrics } from './metrics.js';
import { uuid, toast } from './ui/dom.js';
import {
  state, subscribe, addMessage, applyReceipt, setConnection, setOutboxCount,
  setConversations, upsertConversation, setUsers, setPresence, upsertUser,
} from './store.js';

const PROTOCOL_KEY = 'chat_protocol';
const RETRY_EVERY_MS = 3000;

let transport = null;
let outbox = [];          // messages waiting for an ack, oldest first
let flushing = false;     // true while we are sending the outbox
let retryTimer = null;
let firstSyncDone = false;
let unsubscribeStore = null;
const receiptsInFlight = new Set(); // 'delivered:<messageId>' / 'read:<messageId>' being sent now

/* ---------------- protocol choice ---------------- */

export function getProtocol() {
  return localStorage.getItem(PROTOCOL_KEY) || CONFIG.DEFAULT_PROTOCOL;
}

export function switchProtocol(protocol) {
  localStorage.setItem(PROTOCOL_KEY, protocol);
  connect(protocol);
}

/** Only for testing in mock mode: pretend the Wi-Fi drops. */
export function simulateDrop(seconds) {
  if (transport?.simulateDrop) transport.simulateDrop(seconds);
  else toast('Only available in mock mode — turn off Wi-Fi on the phone instead');
}

/* ---------------- start / stop ---------------- */

export function startMessaging() {
  firstSyncDone = false;
  outbox = loadOutbox();
  outbox.forEach((m) => addMessage({ ...m, status: 'pending' })); // show unsent ones
  setOutboxCount(outbox.length);

  connect(getProtocol());
  retryTimer = setInterval(flushOutbox, RETRY_EVERY_MS);
  document.addEventListener('visibilitychange', onVisibilityChange);
  // Any change (new message, chat opened, ...) may mean a receipt is due.
  unsubscribeStore = subscribe(sendDueReceipts);
}

export function stopMessaging() {
  clearInterval(retryTimer);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  unsubscribeStore?.();
  unsubscribeStore = null;
  receiptsInFlight.clear();
  transport?.disconnect();
  transport = null;
}

function connect(protocol) {
  transport?.disconnect();
  const t = createTransport(protocol, getToken());
  transport = t;
  t.onStatus = (status) => {
    if (transport !== t) return; // an old transport we replaced
    setConnection(status, t.label);
    if (status === 'online') onOnline();
  };
  t.onFrame = handleFrame;
  t.connect();
}

/** Phone screen turned back on → try to reconnect immediately. */
function onVisibilityChange() {
  if (document.visibilityState === 'visible') {
    transport?.reconnectNow?.();
    sendDueReceipts(); // screen back on with a chat open → those messages are now "read"
  }
}

/* ---------------- reconnect: catch up ---------------- */

async function onOnline() {
  try {
    // We may have been added to a new group while offline,
    // and people came and went (online / last seen) while we were away.
    const [conversations, users] = await Promise.all([api.getConversations(), api.getUsers()]);
    setConversations(conversations);
    setUsers(users);
    // Everything stored on the server after the newest message we have.
    const missed = await api.getMissedMessages(state.lastServerTime);
    for (const msg of missed) addMessage({ ...msg, status: 'sent' }, { fromOthers: firstSyncDone });
    firstSyncDone = true;
  } catch (err) {
    console.warn('Could not fetch missed messages:', err);
  }
  flushOutbox();
  sendDueReceipts();
}

/* ---------------- receiving ---------------- */

function handleFrame(frame) {
  switch (frame.type) {
    case 'message': {
      const msg = frame.payload;
      if (!state.conversations.has(msg.conversationId)) refreshConversations();
      addMessage({ ...msg, status: 'sent' }, { fromOthers: true });
      break;
    }
    case 'conversation':
      upsertConversation(frame.payload);
      break;
    case 'user':
      // someone new registered → they appear in "New chat"
      upsertUser(frame.payload);
      break;
    case 'presence':
      // { userId, online, lastSeen } → "online" / "last seen today at 14:32"
      setPresence(frame);
      break;
    case 'receipt':
      // Someone got / saw messages → the ticks on them change.
      applyReceipt(frame);
      break;
    case 'error':
      toast(frame.message || 'Server error');
      break;
    default:
      console.log('[messaging] unknown frame type:', frame.type); // e.g. 'stats' — ignored
  }
}

async function refreshConversations() {
  try {
    setConversations(await api.getConversations());
  } catch { /* will retry on next reconnect */ }
}

/* ---------------- sending ---------------- */

export function sendText(conversationId, rawText) {
  const text = rawText.trim();
  if (!text) return;

  const sealed = e2e.encrypt(conversationId, text); // { text, encrypted, nonce }
  const message = {
    messageId: uuid(),            // made on the phone → resends keep the SAME id
    conversationId,
    senderId: state.me.id,
    senderName: state.me.displayName,
    ...sealed,
    sentAt: Date.now(),
    serverTime: null,             // filled from the server's ack
    status: 'pending',
  };

  addMessage(message);
  outbox.push(message);
  saveOutbox();
  flushOutbox();
}

/** Only the agreed fields go on the wire (no `status`, no `serverTime`). */
function toWire(m) {
  const { messageId, conversationId, senderId, senderName, text, encrypted, nonce, sentAt } = m;
  return { messageId, conversationId, senderId, senderName, text, encrypted, nonce, sentAt };
}

/** Send waiting messages one by one, in order. Stops at the first failure. */
async function flushOutbox() {
  if (flushing || !transport || transport.status !== 'online' || outbox.length === 0) return;
  flushing = true;
  try {
    while (outbox.length && transport?.status === 'online') {
      const msg = outbox[0];
      const started = performance.now();
      try {
        const ack = await transport.send({ type: 'message', payload: toWire(msg) });
        metrics.recordRtt({
          protocol: getProtocol(),
          encrypted: msg.encrypted,
          chatType: state.conversations.get(msg.conversationId)?.type || 'unknown',
          rttMs: performance.now() - started,
        });
        outbox.shift();
        addMessage({ ...msg, serverTime: ack.serverTime, status: 'sent' });
      } catch (err) {
        if (err.permanent) {
          // The server said NO (e.g. not a member) → retrying will not help.
          outbox.shift();
          addMessage({ ...msg, status: 'failed' });
          toast(`Message not sent: ${err.message}`);
        } else {
          break; // temporary problem → keep it, try again later
        }
      } finally {
        saveOutbox();
      }
    }
  } finally {
    flushing = false;
    setOutboxCount(outbox.length);
  }
}

/* ---------------- receipts (✓✓ grey = delivered, ✓✓ blue = read) ---------------- */

/**
 * Look at every message from someone else and tell the server what is new:
 *   - it is on this phone            → 'delivered'
 *   - its chat is open and on screen → 'read'
 * Failed receipts are simply retried on the next change / reconnect,
 * because the message still won't have my id in deliveredTo / readBy.
 */
function sendDueReceipts() {
  const me = state.me?.id;
  if (!me || !transport || transport.status !== 'online') return;
  const seeing = document.visibilityState === 'visible' ? state.activeConversationId : null;

  for (const [conversationId, box] of state.messages) {
    const due = { delivered: [], read: [] };
    for (const msg of box.values()) {
      if (msg.senderId === me || msg.serverTime == null) continue;
      const status = conversationId === seeing && !msg.readBy?.includes(me) ? 'read'
        : !msg.deliveredTo?.includes(me) && !msg.readBy?.includes(me) ? 'delivered'
        : null;
      if (status && !receiptsInFlight.has(`${status}:${msg.messageId}`)) due[status].push(msg.messageId);
    }
    for (const status of ['delivered', 'read']) {
      if (due[status].length) sendReceipt(conversationId, status, due[status]);
    }
  }
}

async function sendReceipt(conversationId, status, messageIds) {
  const keys = messageIds.map((id) => `${status}:${id}`);
  keys.forEach((k) => receiptsInFlight.add(k));
  try {
    await transport.sendReceipt({ type: 'receipt', status, conversationId, messageIds });
    // Remember it locally too, so we don't send it again.
    applyReceipt({ conversationId, messageIds, userId: state.me.id, status });
  } catch (err) {
    console.warn(`[messaging] ${status} receipt not sent (will retry):`, err.message);
  } finally {
    keys.forEach((k) => receiptsInFlight.delete(k));
  }
}

/* ---------------- outbox survives closing the browser ---------------- */

const outboxKey = () => `chat_outbox_${state.me?.id}`;

function loadOutbox() {
  try {
    return JSON.parse(localStorage.getItem(outboxKey())) || [];
  } catch {
    return [];
  }
}

function saveOutbox() {
  localStorage.setItem(outboxKey(), JSON.stringify(outbox));
  setOutboxCount(outbox.length);
}

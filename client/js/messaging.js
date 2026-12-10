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
 *      for changes since the last completed snapshot and flush the outbox.
 *   5. PRESENCE: the server pushes { type:'presence', userId, online, lastSeen }
 *      whenever someone connects or disconnects (WhatsApp "last seen").
 *   6. RECEIPTS (WhatsApp ticks): tell the server "delivered" for every
 *      message from others that reached this phone, and "read" for the
 *      ones in the chat that is open on screen.
 *
 * Message fields (agreed with Person B and C, see API-CONTRACT.md):
 *   messageId, conversationId, senderId, senderName,
 *   text, encrypted, nonce, sentAt, serverTime
 *   + kind:'voice', mime, durationMs for voice messages (audio as base64 in `text`)
 * plus `deliveredTo` / `readBy` (userIds), filled by the server from receipts.
 * The field `status` ('pending' | 'sent' | 'failed') exists only on the phone.
 */

import { CONFIG } from './config.js';
import { api, getToken } from './api.js';
import { createTransport } from './transport/transport.js';
import { e2e } from './e2e.js';
import { metrics } from './metrics.js';
import * as p2p from './p2p.js';
import { forgetAllPlayers } from './voice.js';
import { uuid, toast } from './ui/dom.js';
import { messageStorage } from './localMessages.js';
import {
  state, subscribe, addMessage, applyReceipt, setConnection, setOutboxCount,
  setConversations, upsertConversation, setUsers, setPresence, upsertUser, setP2pState, setPinLocal,
} from './store.js';

const PROTOCOL_KEY = 'chat_protocol';
const RETRY_EVERY_MS = 3000;
const P2P_RETRY_MS = 10000;

let transport = null;
let session = null;
let retryTimer = null;
let unsubscribeStore = null;
const p2pLastTry = new Map();        // userId → when we last tried to open a direct link

/* ---------------- protocol choice ---------------- */

export function getProtocol() {
  return localStorage.getItem(PROTOCOL_KEY) === 'sse' ? 'sse' : CONFIG.DEFAULT_PROTOCOL;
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

export function startMessaging({ onSessionExpired, onConversationsLoaded }) {
  const userId = state.me.id;
  const queue = messageStorage('outbox', userId);
  const directLog = messageStorage('p2p_log', userId);
  const outbox = queue.list().filter((message) => message.senderId === userId);
  session = {
    userId, queue, directLog, outbox, cursor: 0, synced: false, receiptsInFlight: new Set(),
    retrying: new Set(outbox.map((message) => message.messageId)), onSessionExpired, onConversationsLoaded,
  };
  directLog.list().forEach((message) => addMessage(message));
  outbox.forEach((message) => addMessage({ ...message, status: 'pending' }));
  setOutboxCount(outbox.length);

  p2p.init(state.me.id, {
    sendSignal: (frame) => (transport ? transport.sendSignal(frame) : Promise.reject(new Error('offline'))),
    onFrame: handleP2pFrame,
    onStateChange: setP2pState,
  });

  connect(getProtocol());
  retryTimer = setInterval(() => {
    flushOutbox();
    sendDueReceipts();
    maybeConnectP2p();
    if (session?.needsSync && transport) synchronize(transport);
  }, RETRY_EVERY_MS);
  document.addEventListener('visibilitychange', onVisibilityChange);
  // Any change (new message, chat opened, ...) may mean a receipt is due,
  // or that we should open a direct P2P link.
  unsubscribeStore = subscribe(() => {
    sendDueReceipts();
    maybeConnectP2p();
  });
}

export function stopMessaging() {
  clearInterval(retryTimer);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  unsubscribeStore?.();
  unsubscribeStore = null;
  session?.syncing?.controller.abort();
  session = null;
  forgetAllPlayers();
  e2e.clearCache();
  p2p.closeAll();
  p2pLastTry.clear();
  transport?.disconnect();
  transport = null;
}

function connect(protocol) {
  const current = session;
  if (!current) return;
  transport?.disconnect();
  const t = createTransport(protocol, getToken(), current.userId);
  transport = t;
  t.protocol = protocol;
  const liveWebSocket = protocol === 'ws' && CONFIG.MODE === 'live';
  let connectedBefore = false;
  t.onStatus = (status) => {
    if (transport !== t) return; // an old transport we replaced
    setConnection(status, t.label);
    if (status === 'online') {
      if (connectedBefore && liveWebSocket) synchronize(t, { restart: true });
      else if (current.syncing?.transport === t) current.syncAgain = true;
      else synchronize(t);
      connectedBefore = true;
      if (liveWebSocket) flushOutbox();
    }
  };
  t.onFrame = (frame) => {
    if (transport !== t) return;
    if (frame.type === 'sessionExpired') session?.onSessionExpired();
    else handleFrame(frame);
  };
  t.connect();
  // Listing conversations and loading history can still work over HTTP if
  // the selected live transport is slow to open or temporarily unavailable.
  if (!current.synced) synchronize(t);
}

/** Phone screen turned back on → try to reconnect immediately. */
function onVisibilityChange() {
  if (document.visibilityState === 'visible') {
    transport?.reconnectNow?.();
    sendDueReceipts(); // screen back on with a chat open → those messages are now "read"
  }
}

/* ---------------- reconnect: catch up ---------------- */

async function synchronize(t, { restart = false } = {}) {
  const current = session;
  if (!current || (!restart && current.syncing?.transport === t)) return;
  current.syncing?.controller.abort();
  const controller = new AbortController();
  const { signal } = controller;
  const timeout = setTimeout(() => controller.abort(), CONFIG.HTTP_TIMEOUT_MS);
  const sync = { transport: t, controller };
  const isCurrent = () => session === current && transport === t && current.syncing === sync;
  current.syncing = sync;
  current.syncAgain = false;
  try {
    // Apply each response as it becomes available so a slow directory or
    // history request cannot hold up the rest of startup.
    const requests = [
      api.getConversations(signal).then((conversations) => {
        if (!isCurrent()) return;
        setConversations(conversations);
        current.onConversationsLoaded(conversations);
      }),
      api.getUsers(signal).then((users) => {
        if (isCurrent()) setUsers(users);
      }),
      api.getMissedMessages(current.cursor, signal).then((missed) => {
        if (!isCurrent()) return;
        // Live pushes and ACKs may overtake this request. Only a fully applied
        // history snapshot can advance the cursor past an offline gap.
        for (const msg of missed) {
          acceptServerMessage(msg, current.synced);
          current.cursor = Math.max(current.cursor, msg.serverTime || 0, msg.receiptTime || 0);
        }
        current.synced = true;
      }),
    ];
    const results = await Promise.allSettled(requests.map((request) => request.catch((error) => {
      if (error.status === 401 && isCurrent()) current.onSessionExpired();
      throw error;
    })));
    if (!isCurrent()) return;
    const errors = results.filter(({ status }) => status === 'rejected').map(({ reason }) => reason);
    current.needsSync = errors.length > 0 || current.syncAgain;
    if (errors.length) console.warn('Could not synchronize chats:', errors[0].message);
  } finally {
    clearTimeout(timeout);
    if (current.syncing === sync) current.syncing = null;
  }
  if (current.syncAgain && t.status === 'online') synchronize(t);
  flushOutbox();
  sendDueReceipts();
}

/* ---------------- receiving ---------------- */

function handleFrame(frame) {
  switch (frame.type) {
    case 'message': {
      const msg = frame.payload;
      if (!state.conversations.has(msg.conversationId)) refreshConversations();
      acceptServerMessage(msg, true);
      break;
    }
    case 'conversation':
      upsertConversation(frame.payload);
      break;
    case 'user':
      // someone new registered → they appear in "New chat"
      upsertUser(frame.payload);
      break;
    case 'pin':
      // I pinned / unpinned a chat on another device
      setPinLocal(frame.conversationId, frame.pinnedAt);
      break;
    case 'signal':
      // P2P introduction (offer / answer / addresses) relayed by the server
      if ([...state.conversations.values()].some((conv) => conv.type === 'private' && conv.members.includes(frame.from))) {
        p2p.handleSignal(frame);
      }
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
  const current = session;
  try {
    const conversations = await api.getConversations();
    if (session === current) setConversations(conversations);
  } catch { /* will retry on next reconnect */ }
}

function acceptServerMessage(msg, fromOthers) {
  if (state.messages.get(msg.conversationId)?.get(msg.messageId)?.via === 'p2p') {
    session.directLog.remove(msg.messageId);
  }
  addMessage({ ...msg, status: 'sent', via: undefined }, { fromOthers });
}

/* ---------------- sending ---------------- */

export function sendText(conversationId, rawText) {
  const text = rawText.trim();
  return Boolean(text && submit(conversationId, text, { kind: 'text' }));
}

/**
 * A recorded voice message: { base64, mime, durationMs } from voice.js.
 * The audio (base64) goes in `text`, so encryption, outbox, ticks… all work the same.
 */
export function sendVoice(conversationId, { base64, mime, durationMs }) {
  submit(conversationId, base64, { kind: 'voice', mime, durationMs });
}

// A data channel message bigger than this may not fit through WebRTC (SCTP)
// on every browser → long voice messages go through the server instead.
const P2P_MAX_CHARS = 200 * 1024;

function submit(conversationId, content, extra) {
  if (!session || !state.conversations.has(conversationId)) return false;
  if (extra.kind === 'text' && content.length > 20_000) {
    toast('Message is too long');
    return false;
  }
  const sealed = e2e.encrypt(conversationId, content);
  if (extra.kind === 'voice' && sealed.text.length > 1_536_000) {
    toast('Voice message is too long');
    return false;
  }
  const message = {
    messageId: uuid(),            // made on the phone → resends keep the SAME id
    conversationId,
    senderId: state.me.id,
    senderName: state.me.displayName,
    ...sealed,
    ...extra,
    sentAt: Date.now(),
    serverTime: null,             // filled from the server's ack
    status: 'pending',
  };

  if (!session.queue.put(message)) {
    toast('Phone storage is full. Free space before sending this message.');
    return false;
  }
  addMessage(message);
  session.outbox.push(message);
  setOutboxCount(session.outbox.length);
  flushOutbox();
  return true;
}

/** Only the agreed fields go on the wire (no `status`, no `serverTime`). */
function toWire(m) {
  const { messageId, conversationId, senderId, senderName, text, encrypted, nonce, sentAt } = m;
  const wire = { messageId, conversationId, senderId, senderName, text, encrypted, nonce, sentAt };
  if (m.kind === 'voice') Object.assign(wire, { kind: 'voice', mime: m.mime, durationMs: m.durationMs });
  return wire;
}

/** Send waiting messages one by one, in order. Stops at the first failure. */
async function flushOutbox() {
  const current = session;
  if (!current || current.flushing) return;
  const { outbox, queue, retrying } = current;
  current.flushing = true;
  try {
    while (session === current && outbox.length) {
      const msg = outbox[0];
      const peerId = p2pPeerOf(msg.conversationId);
      const direct = !retrying.has(msg.messageId) && peerId && p2p.isOpen(peerId) && msg.text.length < P2P_MAX_CHARS;
      const t = transport;
      if (!direct && t?.status !== 'online') break;
      const firstAttempt = !retrying.has(msg.messageId);
      retrying.add(msg.messageId);
      const started = performance.now();
      try {
        let sent;
        let duplicate = false;
        if (direct) {
          await p2p.sendMessage(peerId, toWire(msg));
          sent = { ...msg, via: 'p2p', status: 'sent', deliveredTo: [peerId] };
          if (!current.directLog.put(sent)) continue; // Keep the outbox item for server fallback.
        } else {
          const ack = await t.send({ type: 'message', payload: toWire(msg) });
          if (ack?.messageId !== msg.messageId || !Number.isSafeInteger(ack.serverTime)) throw new Error('Invalid server acknowledgement');
          sent = { ...msg, serverTime: ack.serverTime, status: 'sent' };
          duplicate = ack.duplicate;
        }
        outbox.shift();
        queue.remove(msg.messageId);
        retrying.delete(msg.messageId);
        if (session !== current) return;
        if (firstAttempt && !duplicate) metrics.recordRtt({
          protocol: direct ? 'p2p' : t.protocol,
          encrypted: msg.encrypted,
          chatType: state.conversations.get(msg.conversationId)?.type || 'unknown',
          rttMs: performance.now() - started,
        });
        addMessage(sent);
      } catch (err) {
        if (session !== current) return;
        if (direct) continue; // Retry through the server with the same ID.
        if (err.permanent) {
          // The server said NO (e.g. not a member) → retrying will not help.
          outbox.shift();
          queue.remove(msg.messageId);
          retrying.delete(msg.messageId);
          addMessage({ ...msg, status: 'failed' });
          toast(`Message not sent: ${err.message}`);
        } else {
          break; // temporary problem → keep it, try again later
        }
      }
    }
  } finally {
    current.flushing = false;
    if (session === current) setOutboxCount(outbox.length);
  }
}

/* ---------------- pinned chats ---------------- */

/** Pin / unpin a chat. Shown at once; undone if the server says no (e.g. already 3 pinned). */
export async function setChatPinned(conversationId, pinned) {
  const current = session;
  const before = state.pins.get(conversationId) ?? null;
  setPinLocal(conversationId, pinned ? before || Date.now() : null);
  try {
    const { pinnedAt } = await api.setPinned(conversationId, pinned);
    if (session === current) setPinLocal(conversationId, pinnedAt);
  } catch (err) {
    if (session !== current) return;
    setPinLocal(conversationId, before);
    toast(err.message);
  }
}

/* ---------------- peer-to-peer (see p2p.js) ---------------- */

/** The other person of a private chat, if P2P is on. */
function p2pPeerOf(conversationId) {
  const conv = state.conversations.get(conversationId);
  if (!p2p.isEnabled() || conv?.type !== 'private') return null;
  return conv.members.find((id) => id !== state.me.id) || null;
}

/** Chat open + other person online → try to open a direct link (retry every 10 s). */
function maybeConnectP2p() {
  if (!transport || transport.status !== 'online') return;
  const peerId = p2pPeerOf(state.activeConversationId);
  if (!peerId || p2p.stateOf(peerId) || !state.users.get(peerId)?.online) return;
  if (Date.now() - (p2pLastTry.get(peerId) || 0) < P2P_RETRY_MS) return;
  p2pLastTry.set(peerId, Date.now());
  p2p.connect(peerId);
}

/** A frame that arrived on a direct link from `fromId`. */
function handleP2pFrame(fromId, frame) {
  const conv = state.conversations.get(frame.payload?.conversationId ?? frame.conversationId);
  // Only accept what belongs to OUR private chat with this person.
  if (!session || conv?.type !== 'private' || !conv.members.includes(fromId) || !conv.members.includes(session.userId)) return false;

  if (frame.type === 'message') {
    const { messageId, text, encrypted, nonce, sentAt, kind, mime, durationMs } = frame.payload;
    if (typeof messageId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(messageId) || typeof text !== 'string' ||
        !text.trim() || text.length > P2P_MAX_CHARS || typeof encrypted !== 'boolean' ||
        (kind !== undefined && kind !== 'text' && kind !== 'voice') ||
        (!encrypted && kind !== 'voice' && text.length > 20_000) ||
        (encrypted && (typeof nonce !== 'string' || !/^[A-Za-z0-9+/]{32}$/.test(nonce)))) return false;
    if ((encrypted || kind === 'voice') && (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text))) return false;
    if (kind === 'voice' && (typeof mime !== 'string' || mime.length > 100 || !/^audio\/[\w.+-]+(;[\w=.,\s-]*)?$/.test(mime) ||
        !Number.isInteger(durationMs) || durationMs < 1 || durationMs > 120_000)) return false;
    const existing = state.messages.get(conv.id)?.get(messageId);
    if (existing) return existing.senderId === fromId && existing.text === text && existing.nonce === (nonce ?? null);
    const voice = kind === 'voice'
      ? { kind, mime, durationMs }
      : { kind: 'text' };
    const message = {
      ...voice,
      messageId, conversationId: conv.id, text, encrypted, nonce: encrypted ? nonce : null,
      sentAt: Number.isSafeInteger(sentAt) && sentAt > 0 && sentAt <= 8.64e15 ? sentAt : Date.now(),
      senderId: fromId, // trust the link, not the payload
      senderName: state.users.get(fromId)?.displayName || fromId,
      serverTime: null, via: 'p2p', status: 'sent', deliveredTo: [session.userId],
    };
    if (!session.directLog.put(message)) return false;
    addMessage(message, { fromOthers: true });
    return true;
  }
  if (frame.type === 'receipt' && frame.status === 'read' && Array.isArray(frame.messageIds)) {
    const box = state.messages.get(conv.id);
    const ids = frame.messageIds.filter((id) => {
      const message = box?.get(id);
      return message?.senderId === session.userId && message.via === 'p2p' && message.serverTime == null;
    });
    applyReceipt({ conversationId: conv.id, messageIds: ids, userId: fromId, status: 'read' });
    for (const id of ids) session.directLog.put(box.get(id));
  }
  return false;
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
  const current = session;
  if (!current) return;
  const me = current.userId;
  const chatVisible = document.body.dataset.screen === 'chat' || window.matchMedia('(min-width: 800px)').matches;
  const seeing = document.visibilityState === 'visible' && chatVisible ? state.activeConversationId : null;

  for (const [conversationId, box] of state.messages) {
    const due = { delivered: [], read: [] };
    const directRead = [];
    for (const msg of box.values()) {
      if (msg.senderId === me) continue;
      if (msg.via === 'p2p' && msg.serverTime == null) {
        // came over the direct link → its read receipt goes back the same way
        if (conversationId === seeing && !msg.readBy?.includes(me)) directRead.push(msg);
        continue;
      }
      if (msg.serverTime == null || transport?.status !== 'online') continue;
      const status = conversationId === seeing && !msg.readBy?.includes(me) ? 'read'
        : !msg.deliveredTo?.includes(me) && !msg.readBy?.includes(me) ? 'delivered'
        : null;
      if (status && !current.receiptsInFlight.has(`${status}:${msg.messageId}`)) due[status].push(msg.messageId);
    }
    for (const status of ['delivered', 'read']) {
      const ids = due[status];
      for (let i = 0; i < ids.length; i += 500) sendReceipt(current, conversationId, status, ids.slice(i, i + 500));
    }
    if (directRead.length) {
      const messageIds = directRead.map((m) => m.messageId);
      if (p2p.sendFrame(directRead[0].senderId, { type: 'receipt', status: 'read', conversationId, messageIds })) {
        applyReceipt({ conversationId, messageIds, userId: me, status: 'read' });
        for (const id of messageIds) current.directLog.put(box.get(id));
      }
    }
  }
}

async function sendReceipt(current, conversationId, status, messageIds) {
  const { receiptsInFlight, userId } = current;
  const keys = messageIds.map((id) => `${status}:${id}`);
  keys.forEach((k) => receiptsInFlight.add(k));
  try {
    const confirmed = await transport.sendReceipt({ type: 'receipt', status, conversationId, messageIds });
    // Remember it locally too, so we don't send it again.
    if (session === current) applyReceipt({ conversationId, messageIds: confirmed?.messageIds ?? messageIds, userId, status });
  } catch (err) {
    console.warn(`[messaging] ${status} receipt not sent (will retry):`, err.message);
  } finally {
    keys.forEach((k) => receiptsInFlight.delete(k));
  }
}

/**
 * store.js — everything the app currently knows, in one object.
 *
 * Views never change data directly; they call store functions.
 * Every change calls notify(), and the app re-draws what is on screen.
 *
 * Messages are kept in a Map keyed by messageId.
 * → If the same message arrives twice (a resend, a reconnect, the
 *   history AND the live push), it simply overwrites itself.
 *   That is the client-side half of "no message duplication".
 */

const listeners = new Set();

export const state = {
  me: null,                       // { id, username, displayName }
  users: new Map(),               // userId → user (+ online, lastSeen from the server)
  conversations: new Map(),       // conversationId → { id, type, name, members[] }
  messages: new Map(),            // conversationId → Map(messageId → message)
  unread: new Map(),              // conversationId → number
  activeConversationId: null,     // chat open on screen
  connection: { status: 'offline', label: '' },
  outboxCount: 0,                 // messages waiting to be sent
  p2p: new Map(),                 // userId → 'connecting' | 'open'  (direct WebRTC link)
  pins: new Map(),                // conversationId → pinnedAt (MY pinned chats, saved on the server)
};

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Apply a batch of changes in one turn. Network updates and their listeners
// must still run when the browser defers animation frames during a reload.
let scheduled = false;
export function notify() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    listeners.forEach((fn) => fn(state));
  });
}

/* ---------------- users & conversations ---------------- */

export function setMe(user) {
  state.me = user;
  notify();
}

export function setUsers(list) {
  state.users = new Map(list.map((u) => [u.id, u]));
  notify();
}

/**
 * Someone came online / went offline: { userId, online, lastSeen }.
 * lastSeen = ms when their last connection closed (null if never seen).
 */
export function setPresence({ userId, online, lastSeen }) {
  const user = state.users.get(userId);
  if (!user || (user.online === online && user.lastSeen === lastSeen)) return;
  state.users.set(userId, { ...user, online, lastSeen });
  notify();
}

export function upsertUser(user) {
  state.users.set(user.id, { ...state.users.get(user.id), ...user });
  notify();
}

export function upsertConversation(conv) {
  // pinnedAt is per user: only the server's list for ME has it. A 'conversation'
  // push (e.g. someone renamed a group) doesn't, and must not unpin the chat.
  if ('pinnedAt' in conv) setPinLocal(conv.id, conv.pinnedAt);
  state.conversations.set(conv.id, conv);
  if (!state.messages.has(conv.id)) state.messages.set(conv.id, new Map());
  notify();
}

export function setConversations(list) {
  list.forEach(upsertConversation);
}

export function removeConversation(id) {
  state.conversations.delete(id);
  state.messages.delete(id);
  state.unread.delete(id);
  state.pins.delete(id);
  notify();
}

/** Pin (pinnedAt = ms) or unpin (null) a chat on this phone's screen. */
export function setPinLocal(conversationId, pinnedAt) {
  if (pinnedAt) state.pins.set(conversationId, pinnedAt);
  else state.pins.delete(conversationId);
  notify();
}

/** Name to show: group name, or the OTHER person's name for a private chat. */
export function conversationTitle(conv) {
  if (!conv) return '';
  if (conv.type === 'group') return conv.name || 'Group';
  const otherId = conv.members.find((id) => id !== state.me?.id) || conv.members[0];
  return userName(otherId);
}

export function userName(userId) {
  return state.users.get(userId)?.displayName || userId;
}

/* ---------------- messages ---------------- */

/**
 * Add or update a message. Returns true if it is NEW.
 * `fromOthers` = it arrived from the network (so it may be unread).
 */
export function addMessage(msg, { fromOthers = false } = {}) {
  if (!state.messages.has(msg.conversationId)) state.messages.set(msg.conversationId, new Map());
  const box = state.messages.get(msg.conversationId);
  const existing = box.get(msg.messageId);
  if (existing?.serverTime != null && msg.serverTime == null) return false;
  const becameServerMessage = existing?.via === 'p2p' && existing.serverTime == null && msg.serverTime != null;
  const previousReceipts = becameServerMessage ? null : existing;
  box.set(msg.messageId, {
    ...existing,
    ...msg,
    // Preserve server receipts across stale snapshots. A direct receipt still
    // needs to be acknowledged through the server if delivery falls back.
    deliveredTo: union(previousReceipts?.deliveredTo, msg.deliveredTo),
    readBy: union(previousReceipts?.readBy, msg.readBy),
  });

  const isNew = !existing;
  if (isNew && fromOthers && msg.senderId !== state.me?.id && msg.conversationId !== state.activeConversationId) {
    state.unread.set(msg.conversationId, (state.unread.get(msg.conversationId) || 0) + 1);
  }
  notify();
  return isNew;
}

const union = (a = [], b = []) => [...new Set([...a, ...b])];

/**
 * A receipt from the server: `userId` got (delivered) or opened (read)
 * these messages. Read always implies delivered.
 */
export function applyReceipt({ conversationId, messageIds = [], userId, status }) {
  const box = state.messages.get(conversationId);
  if (!box) return;
  let changed = false;
  for (const id of messageIds) {
    const msg = box.get(id);
    if (!msg) continue;
    const deliveredTo = union(msg.deliveredTo, [userId]);
    const readBy = status === 'read' ? union(msg.readBy, [userId]) : msg.readBy || [];
    if (deliveredTo.length !== (msg.deliveredTo || []).length || readBy.length !== (msg.readBy || []).length) {
      box.set(id, { ...msg, deliveredTo, readBy });
      changed = true;
    }
  }
  if (changed) notify();
}

/**
 * What the ticks on MY message should show (like WhatsApp):
 *   pending   🕓  still in the outbox
 *   failed    ⚠️  the server refused it
 *   sent      ✓   the server stored it
 *   delivered ✓✓  reached the phone of EVERY other member
 *   read      ✓✓ (blue)  EVERY other member opened the chat and saw it
 */
export function deliveryStatus(msg) {
  if (msg.status === 'pending' || msg.status === 'failed') return msg.status;
  const conv = state.conversations.get(msg.conversationId);
  const others = conv ? conv.members.filter((id) => id !== msg.senderId) : [];
  if (others.length === 0) return 'sent';
  const readBy = msg.readBy || [];
  const deliveredTo = msg.deliveredTo || [];
  if (others.every((id) => readBy.includes(id))) return 'read';
  if (others.every((id) => deliveredTo.includes(id) || readBy.includes(id))) return 'delivered';
  return 'sent';
}

/** Messages of one chat, oldest first (server order when we know it). */
export function messagesOf(conversationId) {
  const box = state.messages.get(conversationId);
  if (!box) return [];
  return [...box.values()].sort(byServerOrder);
}

/**
 * Acked messages in server order; not-yet-acked ones (no serverTime) go last.
 * Peer-to-peer messages never touch the server, so they use the time they
 * were sent instead (phones on the same LAN have close-enough clocks).
 */
const orderTime = (m) => m.serverTime ?? (m.via === 'p2p' && m.status !== 'pending' ? m.sentAt : null);
function byServerOrder(a, b) {
  const aTime = orderTime(a);
  const bTime = orderTime(b);
  if (aTime != null && bTime != null) return aTime - bTime;
  if ((aTime != null) !== (bTime != null)) return aTime != null ? -1 : 1;
  return a.sentAt - b.sentAt;
}

export function lastMessageOf(conversationId) {
  const list = messagesOf(conversationId);
  return list[list.length - 1] || null;
}

/* ---------------- screen state ---------------- */

export function openConversation(conversationId) {
  state.activeConversationId = conversationId;
  if (conversationId) state.unread.delete(conversationId);
  notify();
}

export function setP2pState(userId, p2pState) {
  if (p2pState) state.p2p.set(userId, p2pState);
  else state.p2p.delete(userId);
  notify();
}

export function setConnection(status, label) {
  state.connection = { status, label };
  notify();
}

export function setOutboxCount(n) {
  state.outboxCount = n;
  notify();
}

export function clearAll() {
  state.me = null;
  state.users.clear();
  state.conversations.clear();
  state.messages.clear();
  state.unread.clear();
  state.p2p.clear();
  state.pins.clear();
  state.activeConversationId = null;
  state.connection = { status: 'offline', label: '' };
  state.outboxCount = 0;
  notify();
}

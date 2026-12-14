/**
 * store.js — everything the app knows, in one object (same idea as client/js/store.js).
 * Screens read `state` through useStore() and re-render when notify() is called.
 * Messages are kept in a Map keyed by messageId → a message that arrives twice
 * simply overwrites itself (no duplicates on screen).
 */

import { useEffect, useReducer } from 'react';

const listeners = new Set();

export const state = {
  me: null,
  users: new Map(),          // userId → { id, displayName, online, lastSeen }
  conversations: new Map(),  // id → { id, type, name, members }
  messages: new Map(),       // conversationId → Map(messageId → message)
  unread: new Map(),         // conversationId → count
  connection: 'offline',     // 'connecting' | 'online' | 'offline'
  activeConversationId: null,
  outboxCount: 0,
  pins: new Map(),           // conversationId → pinnedAt (my pinned chats, saved on the server)
};

let scheduled = false;
export function notify() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    listeners.forEach((fn) => fn());
  });
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** React hook: re-render this component on every store change. */
export function useStore() {
  const [, rerender] = useReducer((x) => x + 1, 0);
  useEffect(() => subscribe(rerender), []);
  return state;
}

export function setUsers(list) {
  state.users = new Map(list.map((u) => [u.id, u]));
  notify();
}

export function setPresence({ userId, online, lastSeen }) {
  const user = state.users.get(userId);
  if (!user) return;
  state.users.set(userId, { ...user, online, lastSeen });
  notify();
}

export function upsertConversation(conv) {
  if ('pinnedAt' in conv) setPinLocal(conv.id, conv.pinnedAt); // only MY chat list carries pinnedAt
  state.conversations.set(conv.id, conv);
  if (!state.messages.has(conv.id)) state.messages.set(conv.id, new Map());
  notify();
}

export function setPinLocal(conversationId, pinnedAt) {
  if (pinnedAt) state.pins.set(conversationId, pinnedAt);
  else state.pins.delete(conversationId);
  notify();
}

const union = (a = [], b = []) => [...new Set([...a, ...b])];

export function addMessage(msg, { fromOthers = false, viewing = state.activeConversationId } = {}) {
  if (!state.messages.has(msg.conversationId)) state.messages.set(msg.conversationId, new Map());
  const box = state.messages.get(msg.conversationId);
  const existing = box.get(msg.messageId);
  box.set(msg.messageId, {
    ...existing,
    ...msg,
    receiptTime: Math.max(existing?.receiptTime || 0, msg.receiptTime || 0) || null,
    deliveredTo: union(existing?.deliveredTo, msg.deliveredTo),
    readBy: union(existing?.readBy, msg.readBy),
  });
  if (!existing && fromOthers && msg.senderId !== state.me?.id && msg.conversationId !== viewing) {
    state.unread.set(msg.conversationId, (state.unread.get(msg.conversationId) || 0) + 1);
  }
  notify();
}

export function applyReceipt({ conversationId, messageIds = [], userId, status, receiptTime }) {
  const box = state.messages.get(conversationId);
  if (!box) return 0;
  let applied = 0;
  for (const id of messageIds) {
    const m = box.get(id);
    if (!m) continue;
    applied++;
    box.set(id, {
      ...m,
      deliveredTo: union(m.deliveredTo, [userId]),
      readBy: status === 'read' ? union(m.readBy, [userId]) : m.readBy || [],
      receiptTime: Math.max(m.receiptTime || 0, receiptTime || 0) || null,
    });
  }
  if (applied) notify();
  return applied;
}

/** Oldest first, in server order; unsent ones last. */
export function messagesOf(conversationId) {
  const box = state.messages.get(conversationId);
  if (!box) return [];
  return [...box.values()].sort((a, b) => {
    if (a.serverTime != null && b.serverTime != null) return a.serverTime - b.serverTime;
    if ((a.serverTime != null) !== (b.serverTime != null)) return a.serverTime != null ? -1 : 1;
    return a.sentAt - b.sentAt;
  });
}

export function lastMessageOf(conversationId) {
  const list = messagesOf(conversationId);
  return list[list.length - 1] || null;
}

/** ✓ sent · ✓✓ delivered to everyone · blue ✓✓ read by everyone (like WhatsApp). */
export function deliveryStatus(msg) {
  if (msg.status === 'pending' || msg.status === 'failed') return msg.status;
  const conv = state.conversations.get(msg.conversationId);
  const others = conv ? conv.members.filter((id) => id !== msg.senderId) : [];
  if (!others.length) return 'sent';
  if (others.every((id) => msg.readBy?.includes(id))) return 'read';
  if (others.every((id) => msg.deliveredTo?.includes(id) || msg.readBy?.includes(id))) return 'delivered';
  return 'sent';
}

export function conversationTitle(conv) {
  if (!conv) return '';
  if (conv.type === 'group') return conv.name || 'Group';
  const other = conv.members.find((id) => id !== state.me?.id) || conv.members[0];
  return state.users.get(other)?.displayName || other;
}

export function openConversation(id) {
  state.activeConversationId = id;
  if (id) state.unread.delete(id);
  notify();
}

export function setConnection(status) {
  state.connection = status;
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
  state.pins.clear();
  state.activeConversationId = null;
  state.outboxCount = 0;
  state.connection = 'offline';
  notify();
}

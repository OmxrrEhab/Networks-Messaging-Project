/**
 * api.js — the ONLY file that asks the server for data over normal HTTP
 * (login, register, list chats, load history, missed messages...).
 *
 * Live messages (sending/receiving in real time) do NOT go through here;
 * they go through a "transport" (see js/transport/).
 *
 * Every function returns a Promise. In mock mode the same functions
 * call mockBackend instead of fetch(), so the UI code never needs to care.
 * The endpoint list is written down in API-CONTRACT.md.
 */

import { CONFIG } from './config.js';
import { mockBackend } from './mockBackend.js';

const isMock = () => CONFIG.MODE === 'mock';
const MOCK_TOKEN_KEY = 'chat_mock_token';
let token = isMock() ? sessionStorage.getItem(MOCK_TOKEN_KEY) : null;
let accountId = null;

if (!isMock()) {
  // Earlier versions kept bearer credentials in both storage areas.
  sessionStorage.removeItem('chat_token');
  localStorage.removeItem('chat_token');
}

export const getToken = () => token;

export function setSession(user, mockToken) {
  accountId = user?.id ?? null;
  if (!isMock()) return;
  token = mockToken ?? null;
  if (token) sessionStorage.setItem(MOCK_TOKEN_KEY, token);
  else sessionStorage.removeItem(MOCK_TOKEN_KEY);
}

/** Pretend the network takes a little time, so loading states are visible. */
const fakeDelay = (fn) =>
  new Promise((resolve, reject) =>
    setTimeout(() => {
      try {
        resolve(fn());
      } catch (err) {
        reject(err);
      }
    }, 80)
  );

/** Real HTTP request to the Node server. Throws an Error with the server's message. */
async function http(method, path, body, signal = AbortSignal.timeout(CONFIG.HTTP_TIMEOUT_MS)) {
  const res = await fetch(CONFIG.API_BASE + path, {
    method,
    headers: {
      ...(body && { 'Content-Type': 'application/json' }),
      ...(accountId && { 'X-Chat-User': accountId }),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  let data = null;
  try {
    data = await res.json();
  } catch { /* empty body */ }
  if (!res.ok) throw Object.assign(new Error(data?.error || `Server error ${res.status}`), { status: res.status });
  return data;
}

export const api = {
  register(username, password, displayName) {
    if (isMock()) return fakeDelay(() => mockBackend.register({ username, password, displayName }));
    return http('POST', '/register', { username, password, displayName, client: 'browser' });
  },

  login(username, password) {
    if (isMock()) return fakeDelay(() => mockBackend.login({ username, password }));
    return http('POST', '/login', { username, password, client: 'browser' });
  },

  /** Revoke the browser's session and clear its cookie. */
  logout() {
    if (isMock()) return Promise.resolve();
    return http('POST', '/logout');
  },

  /** Who am I? Used when the app opens with a saved token. */
  me() {
    if (isMock()) return fakeDelay(() => mockBackend.me(token));
    return http('GET', '/me');
  },

  getUsers(signal) {
    if (isMock()) return fakeDelay(() => mockBackend.listUsers());
    return http('GET', '/users', undefined, signal);
  },

  getConversations(signal) {
    if (isMock()) return fakeDelay(() => mockBackend.listConversations(token));
    return http('GET', '/conversations', undefined, signal);
  },

  getStats() {
    return http('GET', '/stats');
  },

  createPrivateChat(otherUserId) {
    if (isMock()) return fakeDelay(() => mockBackend.createPrivate(token, otherUserId));
    return http('POST', '/conversations/private', { userId: otherUserId });
  },

  createGroup(name, memberIds) {
    if (isMock()) return fakeDelay(() => mockBackend.createGroup(token, name, memberIds));
    return http('POST', '/groups', { name, memberIds });
  },

  /** Pin / unpin a chat for me → { conversationId, pinnedAt } */
  setPinned(conversationId, pinned) {
    if (isMock()) return fakeDelay(() => mockBackend.setPinned(token, conversationId, pinned));
    return http('PUT', `/conversations/${encodeURIComponent(conversationId)}/pin`, { pinned });
  },

  getMessages(conversationId) {
    if (isMock()) return fakeDelay(() => mockBackend.getMessages(token, conversationId));
    return http('GET', `/conversations/${encodeURIComponent(conversationId)}/messages`);
  },

  /** Messages or receipt changes after the last fully applied sync snapshot. */
  getMissedMessages(since, signal) {
    if (isMock()) return fakeDelay(() => mockBackend.getMissed(token, since));
    return http('GET', `/messages/missed?since=${since || 0}`, undefined, signal);
  },
};

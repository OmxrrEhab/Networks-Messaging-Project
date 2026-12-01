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

const TOKEN_KEY = 'chat_token';
// sessionStorage = one login per TAB (so two tabs can be two users in mock mode)
let token = sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY);

export function getToken() {
  return token;
}

export function setToken(newToken) {
  token = newToken;
  if (newToken) {
    sessionStorage.setItem(TOKEN_KEY, newToken);
    localStorage.setItem(TOKEN_KEY, newToken); // remember me on this phone
  } else {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
  }
}

const isMock = () => CONFIG.MODE === 'mock';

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
async function http(method, path, body) {
  const res = await fetch(CONFIG.API_BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch { /* empty body */ }
  if (!res.ok) throw new Error(data?.error || `Server error ${res.status}`);
  return data;
}

export const api = {
  register(username, password, displayName) {
    if (isMock()) return fakeDelay(() => mockBackend.register({ username, password, displayName }));
    return http('POST', '/register', { username, password, displayName });
  },

  login(username, password) {
    if (isMock()) return fakeDelay(() => mockBackend.login({ username, password }));
    return http('POST', '/login', { username, password });
  },

  /** Forget this login on the server too (best effort). */
  logout() {
    if (isMock()) return Promise.resolve();
    return http('POST', '/logout').catch(() => {});
  },

  /** Who am I? Used when the app opens with a saved token. */
  me() {
    if (isMock()) return fakeDelay(() => mockBackend.me(token));
    return http('GET', '/me');
  },

  getUsers() {
    if (isMock()) return fakeDelay(() => mockBackend.listUsers());
    return http('GET', '/users');
  },

  getConversations() {
    if (isMock()) return fakeDelay(() => mockBackend.listConversations(token));
    return http('GET', '/conversations');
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

  /** Messages stored on the server after `since` (a serverTime). Used after reconnecting. */
  getMissedMessages(since) {
    if (isMock()) return fakeDelay(() => mockBackend.getMissed(token, since));
    return http('GET', `/messages/missed?since=${since || 0}`);
  },
};

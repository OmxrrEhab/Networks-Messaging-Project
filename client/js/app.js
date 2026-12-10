/**
 * app.js — starts the app and decides which screen is shown.
 *
 * Screens:
 *   auth      → login / register (before logging in)
 *   sidebar   → one of: list | newChat | newGroup | settings
 *   main      → the open chat
 *
 * Phone (narrow):  shows sidebar OR chat (body[data-screen] = 'side' | 'chat')
 * Laptop (wide):   shows sidebar AND chat side by side (CSS does this)
 */

import { CONFIG } from './config.js';
import { api, getToken, setSession } from './api.js';
import { state, subscribe, setMe, openConversation, removeConversation, clearAll } from './store.js';
import { startMessaging, stopMessaging } from './messaging.js';
import { h, replaceChildren, fadeIn, toast } from './ui/dom.js';
import { renderAuth } from './ui/authView.js';
import { createStatusBar } from './ui/statusBar.js';
import { createChatListView } from './ui/chatListView.js';
import { createChatView } from './ui/chatView.js';
import { createNewChatView, createNewGroupView } from './ui/newChatView.js';
import { createSettingsView } from './ui/settingsView.js';
import { applyTheme } from './theme.js';
import { metrics } from './metrics.js';

const authRoot = document.getElementById('auth');
const appRoot = document.getElementById('app');
const sidebar = document.getElementById('sidebar');
const main = document.getElementById('main');
const statusRoot = document.getElementById('status-root');

/* ---------- build every view once ---------- */

const statusBar = createStatusBar();
statusRoot.append(statusBar.el);

const views = {
  list: createChatListView({
    onOpen: openChat,
    onNewChat: () => showPanel('newChat'),
    onNewGroup: () => showPanel('newGroup'),
    onSettings: () => showPanel('settings'),
  }),
  newChat: createNewChatView({
    onBack: () => showPanel('list'),
    onOpened: (id) => { showPanel('list'); openChat(id); },
    onNewGroup: () => showPanel('newGroup'),
  }),
  newGroup: createNewGroupView({
    onBack: () => showPanel('list'),
    onOpened: (id) => { showPanel('list'); openChat(id); },
  }),
  settings: createSettingsView({ onBack: () => showPanel('list'), onLogout: logout }),
};
const chatView = createChatView({
  // Use the browser's history so the phone's own Back button works the same way.
  onBack: () => (history.state?.chat ? history.back() : closeChat()),
  onUnavailable: (id) => {
    removeConversation(id);
    returnToList();
  },
});
const emptyMain = h('div', { class: 'empty-main' }, h('div', { class: 'logo' }, '💬'), h('p', {}, 'Pick a chat to start messaging'));

let currentPanel = 'list';
let pendingChat = null;
let conversationsLoaded = false;
let measureStartup = false;
const AUTH_CHANGE_KEY = 'chat_auth_changed';

/* ---------- navigation ---------- */

function showPanel(name) {
  if (name !== 'list' && pendingChat) {
    pendingChat = null;
    history.replaceState(null, '');
  }
  views[currentPanel].exit?.();
  currentPanel = name;
  replaceChildren(sidebar, views[name].el);
  views[name].update(state);
  views[name].enter?.();
  fadeIn(views[name].el);
  document.body.dataset.screen = 'side';
}

function openChat(conversationId, { restoring = false } = {}) {
  if (!state.conversations.has(conversationId)) return;
  pendingChat = null;
  if (!restoring) {
    const entry = { chat: conversationId, userId: state.me.id };
    if (history.state?.chat) history.replaceState(entry, '');
    else history.pushState(entry, '');
  }
  openConversation(conversationId); // also clears its unread count
  if (main.firstElementChild !== chatView.el) replaceChildren(main, chatView.el);
  document.body.dataset.screen = 'chat';
  fadeIn(chatView.el);
  chatView.show(conversationId, { restoreScroll: restoring });
}

function closeChat() {
  chatView.hide();
  openConversation(null);
  replaceChildren(main, emptyMain);
  fadeIn(emptyMain);
  document.body.dataset.screen = 'side';
}

function returnToList() {
  pendingChat = null;
  if (history.state?.chat) history.replaceState(null, '');
  if (currentPanel !== 'list') showPanel('list');
  closeChat();
}

function restoreEntry(entry) {
  if (!state.me) return;
  const conversationId = entry?.userId === state.me.id ? entry.chat : null;
  if (!conversationId) return returnToList();
  if (!conversationsLoaded) {
    pendingChat = conversationId;
    closeChat();
  } else if (state.conversations.has(conversationId)) {
    openChat(conversationId, { restoring: true });
  } else {
    returnToList();
  }
}

window.addEventListener('popstate', (event) => restoreEntry(event.state));

/* ---------- redraw on every change ---------- */

subscribe((s) => {
  statusBar.update(s);
  views[currentPanel].update(s);
  if (s.activeConversationId) chatView.update(s);
  document.title = totalUnread(s) ? `(${totalUnread(s)}) LAN Chat` : 'LAN Chat';
  if (measureStartup && conversationsLoaded && s.users.has(s.me?.id)) {
    measureStartup = false;
    metrics.recordStartup(performance.now());
  }
});

const totalUnread = (s) => [...s.unread.values()].reduce((a, b) => a + b, 0);

/* ---------- login / logout ---------- */

function showAuth() {
  appRoot.hidden = true;
  authRoot.hidden = false;
  fadeIn(authRoot);
  renderAuth(authRoot, { onLoggedIn: ({ user, token }) => {
    setSession(user, token);
    announceAuthChange();
    enterApp(user);
  } });
}

function enterApp(user, { fromSavedLogin = false } = {}) {
  conversationsLoaded = false;
  measureStartup = fromSavedLogin;
  setMe(user);
  authRoot.hidden = true;
  appRoot.hidden = false;
  fadeIn(appRoot);
  showPanel('list');
  if (fromSavedLogin) restoreEntry(history.state);
  else returnToList();

  startMessaging({
    onSessionExpired: endSession,
    onConversationsLoaded(conversations) {
      conversationsLoaded = true;
      if (!pendingChat) return;
      // Check the server's list, since local logs may outlive access to a chat.
      if (conversations.some(({ id }) => id === pendingChat)) openChat(pendingChat, { restoring: true });
      else returnToList();
    },
  });
}

function endSession() {
  stopMessaging();
  pendingChat = null;
  measureStartup = false;
  views[currentPanel].exit?.();
  closeChat();
  history.replaceState(null, '');
  document.querySelectorAll('.modal-backdrop').forEach((el) => el.remove());
  setSession(null);
  clearAll();
  showAuth();
}

async function logout() {
  try {
    await api.logout();
  } catch (err) {
    if (err.status !== 401) return toast('Could not log out. Reconnect to the server and try again.');
  }
  endSession();
  announceAuthChange();
}

function announceAuthChange() {
  if (CONFIG.MODE === 'live') localStorage.setItem(AUTH_CHANGE_KEY, String(performance.timeOrigin + performance.now()));
}

window.addEventListener('storage', (event) => {
  if (CONFIG.MODE === 'live' && event.key === AUTH_CHANGE_KEY) location.reload();
});

/* ---------- start ---------- */

async function boot() {
  applyTheme();
  document.body.dataset.mode = CONFIG.MODE;
  if (CONFIG.MODE === 'mock' && !getToken()) return showAuth();
  try {
    const user = await api.me();
    setSession(user, getToken());
    enterApp(user, { fromSavedLogin: true });
  } catch {
    setSession(null);
    showAuth();
  }
}

boot();

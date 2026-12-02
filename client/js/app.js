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
import { api, getToken, setToken } from './api.js';
import { state, subscribe, setMe, setUsers, setConversations, openConversation, clearAll } from './store.js';
import { startMessaging, stopMessaging } from './messaging.js';
import { h, replaceChildren, fadeIn } from './ui/dom.js';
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
});
const emptyMain = h('div', { class: 'empty-main' }, h('div', { class: 'logo' }, '💬'), h('p', {}, 'Pick a chat to start messaging'));

let currentPanel = 'list';

/* ---------- navigation ---------- */

function showPanel(name) {
  currentPanel = name;
  replaceChildren(sidebar, views[name].el);
  views[name].update(state);
  fadeIn(views[name].el);
  document.body.dataset.screen = 'side';
}

function openChat(conversationId) {
  openConversation(conversationId); // also clears its unread count
  replaceChildren(main, chatView.el);
  fadeIn(chatView.el);
  chatView.show(conversationId);
  document.body.dataset.screen = 'chat';
  history.pushState({ chat: conversationId }, ''); // phone "back" button closes the chat
}

function closeChat() {
  openConversation(null);
  replaceChildren(main, emptyMain);
  fadeIn(emptyMain);
  document.body.dataset.screen = 'side';
}

window.addEventListener('popstate', () => {
  if (state.activeConversationId) closeChat();
});

/* ---------- redraw on every change ---------- */

subscribe((s) => {
  statusBar.update(s);
  views[currentPanel].update(s);
  if (s.activeConversationId) chatView.update(s);
  document.title = totalUnread(s) ? `(${totalUnread(s)}) LAN Chat` : 'LAN Chat';
});

const totalUnread = (s) => [...s.unread.values()].reduce((a, b) => a + b, 0);

/* ---------- login / logout ---------- */

function showAuth() {
  appRoot.hidden = true;
  authRoot.hidden = false;
  fadeIn(authRoot);
  renderAuth(authRoot, { onLoggedIn: ({ user, token }) => { setToken(token); enterApp(user); } });
}

async function enterApp(user, { fromSavedLogin = false } = {}) {
  setMe(user);
  authRoot.hidden = true;
  appRoot.hidden = false;
  fadeIn(appRoot);
  showPanel('list');
  closeChat();
  try {
    const [users, conversations] = await Promise.all([api.getUsers(), api.getConversations()]);
    setUsers(users);
    setConversations(conversations);
    // page start (incl. downloading HTML/JS over Wi-Fi) → chat list ready; compare with mobile/.
    // Only when opened with a saved login, so time spent typing a password doesn't count.
    if (fromSavedLogin) metrics.recordStartup(performance.now());
  } catch (err) {
    console.warn('Could not load users/chats yet:', err); // they reload when we connect
  }
  startMessaging(); // connects and downloads messages
}

function logout() {
  api.logout(); // the server deletes this session token
  stopMessaging();
  setToken(null);
  clearAll();
  showAuth();
}

/* ---------- start ---------- */

async function boot() {
  applyTheme();
  document.body.dataset.mode = CONFIG.MODE;
  if (!getToken()) return showAuth();
  try {
    enterApp(await api.me(), { fromSavedLogin: true }); // saved login on this phone
  } catch {
    setToken(null);
    showAuth();
  }
}

boot();

/**
 * chatListView.js — the list of conversations (home screen).
 *
 * Each row: avatar · chat name · last message preview · time · unread badge · 📌 if pinned.
 * Filter chips: All / Private / Groups.  Search box filters by name.
 * Pinned chats (max 3) stay on top. Long-press (phone) or right-click (laptop)
 * a row to pin / unpin it; the 📌 button in an open chat does the same.
 */

import { h, replaceChildren, avatar, shortTime, tick, openModal } from './dom.js';
import { state, conversationTitle, lastMessageOf, deliveryStatus } from '../store.js';
import { setChatPinned } from '../messaging.js';
import { e2e } from '../e2e.js';
import { formatDuration } from '../voice.js';

const LONG_PRESS_MS = 500;

export function createChatListView({ onOpen, onNewChat, onNewGroup, onSettings }) {
  let filter = 'all'; // 'all' | 'private' | 'group'
  let search = '';
  let forUser = null;
  // After a long-press opened the pin menu, ignore the tap that ends it.
  // Kept here (not on the row) because rows are re-drawn on every change.
  let ignoreTapsUntil = 0;

  const list = h('ul', { class: 'chat-list' });
  const chips = ['all', 'private', 'group'].map((f) =>
    h('button', { class: 'chip', dataset: { filter: f }, onclick: () => { filter = f; update(); } },
      { all: 'All', private: 'Private', group: 'Groups' }[f])
  );
  const searchBox = h('input', {
    class: 'search',
    type: 'search',
    placeholder: 'Search chats',
    oninput: (e) => { search = e.target.value.toLowerCase(); update(); },
  });
  const meName = h('span', { class: 'me-name' });

  const el = h(
    'section',
    { class: 'panel' },
    h(
      'header',
      { class: 'panel-header' },
      h('div', { class: 'title' }, h('h1', {}, 'Chats'), meName),
      h('button', { class: 'icon-btn', title: 'New group', 'aria-label': 'New group', onclick: onNewGroup }, '👥'),
      h('button', { class: 'icon-btn', title: 'New chat', 'aria-label': 'New chat', onclick: onNewChat }, '✏️'),
      h('button', { class: 'icon-btn', title: 'Settings', 'aria-label': 'Settings', onclick: onSettings }, '⚙️')
    ),
    h('div', { class: 'list-tools' }, searchBox, h('div', { class: 'chips' }, chips)),
    list
  );

  function previewText(msg) {
    if (!msg) return 'No messages yet';
    // voice: don't decrypt the whole recording just for a preview
    const text = msg.kind === 'voice'
      ? `🎤 Voice message (${formatDuration(msg.durationMs || 0)})`
      : (() => { const opened = e2e.decrypt(msg); return opened.ok ? opened.text : '🔒 Encrypted message'; })();
    // My last message: show its ticks in front, like WhatsApp.
    return msg.senderId === state.me?.id ? [tick(deliveryStatus(msg)), ' ', text] : text;
  }

  function update() {
    if (state.me !== forUser) {
      forUser = state.me;
      filter = 'all';
      search = '';
      searchBox.value = '';
    }
    meName.textContent = state.me ? `as ${state.me.displayName}` : '';
    chips.forEach((c) => c.classList.toggle('active', c.dataset.filter === filter));

    const rows = [...state.conversations.values()]
      .filter((c) => filter === 'all' || c.type === filter)
      .filter((c) => !search || conversationTitle(c).toLowerCase().includes(search))
      .map((c) => ({ conv: c, last: lastMessageOf(c.id), pinnedAt: state.pins.get(c.id) || 0 }))
      // pinned on top (most recently pinned first), then newest activity on top
      .sort((a, b) => (b.pinnedAt - a.pinnedAt) ||
                      (b.last?.serverTime ?? b.last?.sentAt ?? b.conv.createdAt ?? 0) -
                      (a.last?.serverTime ?? a.last?.sentAt ?? a.conv.createdAt ?? 0));

    if (rows.length === 0) {
      replaceChildren(list, h('li', { class: 'empty' }, search ? 'No chats match your search' : 'No chats yet — tap ✏️ to start one'));
      return;
    }

    replaceChildren(
      list,
      rows.map(({ conv, last, pinnedAt }) => {
        const unread = state.unread.get(conv.id) || 0;
        const title = conversationTitle(conv);
        return h(
          'li',
          {
            class: `chat-row${conv.id === state.activeConversationId ? ' active' : ''}${pinnedAt ? ' pinned' : ''}`,
            tabindex: 0,
            'aria-label': pinnedAt ? `${title}, pinned` : title,
            ...pressHandlers(conv, title),
            onkeydown: (e) => {
              if (e.key === 'Enter') onOpen(conv.id);
              if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) { e.preventDefault(); openRowMenu(conv, title); }
            },
          },
          avatar(title, { group: conv.type === 'group' }),
          h(
            'div',
            { class: 'row-main' },
            h('div', { class: 'row-top' },
              h('span', { class: 'row-title' }, title, e2e.isEnabled(conv.id) ? ' 🔒' : ''),
              h('span', { class: 'row-time' }, shortTime(last?.serverTime ?? last?.sentAt))),
            h('div', { class: 'row-bottom' },
              h('span', { class: 'row-preview' }, previewText(last)),
              pinnedAt ? h('span', { class: 'pin-mark', title: 'Pinned', 'aria-hidden': 'true' }, '📌') : null,
              unread ? h('span', { class: 'badge' }, unread > 99 ? '99+' : unread) : null)
          )
        );
      })
    );
  }

  /**
   * Tap = open. Long-press (500 ms, phones) or right-click (laptops) = pin menu.
   * Android Chrome also fires 'contextmenu' on long-press, so we make sure the
   * menu opens only once and the tap after it doesn't open the chat.
   */
  function pressHandlers(conv, title) {
    let timer = null;
    const cancel = () => clearTimeout(timer);
    const showMenu = () => {
      if (Date.now() < ignoreTapsUntil) return; // already open from this press
      ignoreTapsUntil = Date.now() + 1000;
      openRowMenu(conv, title);
    };
    return {
      onpointerdown: (e) => {
        if (e.pointerType === 'mouse') return; // mouse users right-click
        timer = setTimeout(showMenu, LONG_PRESS_MS);
      },
      onpointerup: cancel,
      onpointerleave: cancel,
      onpointercancel: cancel,
      onpointermove: (e) => (Math.abs(e.movementX) + Math.abs(e.movementY) > 6) && cancel(), // scrolling
      oncontextmenu: (e) => {
        e.preventDefault();
        cancel();
        showMenu();
      },
      onclick: () => {
        if (Date.now() < ignoreTapsUntil) return; // that press opened the menu
        onOpen(conv.id);
      },
    };
  }

  function openRowMenu(conv, title) {
    const pinned = state.pins.has(conv.id);
    openModal({
      title,
      body: h('p', { class: 'muted' }, pinned ? 'This chat is pinned to the top.' : 'Keep this chat at the top of the list (up to 3).'),
      actions: [
        { label: 'Cancel', onClick: (close) => close() },
        {
          label: pinned ? 'Unpin chat' : '📌 Pin chat',
          primary: true,
          onClick: (close) => { close(); setChatPinned(conv.id, !pinned); },
        },
      ],
    });
  }

  return { el, update };
}

/**
 * chatListView.js — the list of conversations (home screen).
 *
 * Each row: avatar · chat name · last message preview · time · unread badge.
 * Filter chips: All / Private / Groups.  Search box filters by name.
 */

import { h, replaceChildren, avatar, shortTime, tick } from './dom.js';
import { state, conversationTitle, lastMessageOf, deliveryStatus } from '../store.js';
import { e2e } from '../e2e.js';

export function createChatListView({ onOpen, onNewChat, onNewGroup, onSettings }) {
  let filter = 'all'; // 'all' | 'private' | 'group'
  let search = '';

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
    const opened = e2e.decrypt(msg);
    const text = opened.ok ? opened.text : '🔒 Encrypted message';
    // My last message: show its ticks in front, like WhatsApp.
    return msg.senderId === state.me?.id ? [tick(deliveryStatus(msg)), ' ', text] : text;
  }

  function update() {
    meName.textContent = state.me ? `as ${state.me.displayName}` : '';
    chips.forEach((c) => c.classList.toggle('active', c.dataset.filter === filter));

    const rows = [...state.conversations.values()]
      .filter((c) => filter === 'all' || c.type === filter)
      .filter((c) => !search || conversationTitle(c).toLowerCase().includes(search))
      .map((c) => ({ conv: c, last: lastMessageOf(c.id) }))
      // newest activity on top
      .sort((a, b) => (b.last?.serverTime ?? b.last?.sentAt ?? b.conv.createdAt ?? 0) -
                      (a.last?.serverTime ?? a.last?.sentAt ?? a.conv.createdAt ?? 0));

    if (rows.length === 0) {
      replaceChildren(list, h('li', { class: 'empty' }, search ? 'No chats match your search' : 'No chats yet — tap ✏️ to start one'));
      return;
    }

    replaceChildren(
      list,
      rows.map(({ conv, last }) => {
        const unread = state.unread.get(conv.id) || 0;
        const title = conversationTitle(conv);
        return h(
          'li',
          {
            class: `chat-row${conv.id === state.activeConversationId ? ' active' : ''}`,
            tabindex: 0,
            onclick: () => onOpen(conv.id),
            onkeydown: (e) => e.key === 'Enter' && onOpen(conv.id),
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
              unread ? h('span', { class: 'badge' }, unread > 99 ? '99+' : unread) : null)
          )
        );
      })
    );
  }

  return { el, update };
}

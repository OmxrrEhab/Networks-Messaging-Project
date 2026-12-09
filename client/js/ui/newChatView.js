/**
 * newChatView.js — two small screens:
 *   createNewChatView  → pick ONE person → private chat
 *   createNewGroupView → name + pick 2 or more people → group chat (Feature 2)
 */

import { h, replaceChildren, avatar, toast } from './dom.js';
import { state, upsertConversation } from '../store.js';
import { api } from '../api.js';

function otherUsers() {
  return [...state.users.values()]
    .filter((u) => u.id !== state.me?.id)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function panelHeader(title, onBack) {
  return h(
    'header',
    { class: 'panel-header' },
    h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: onBack }, '←'),
    h('div', { class: 'title' }, h('h1', {}, title))
  );
}

/* ---------------- private chat ---------------- */

export function createNewChatView({ onBack, onOpened, onNewGroup }) {
  const list = h('ul', { class: 'chat-list' });
  const el = h(
    'section',
    { class: 'panel' },
    panelHeader('New chat', onBack),
    h('button', { class: 'chat-row new-group-row', onclick: onNewGroup }, avatar('Group', { group: true }), h('span', { class: 'row-title' }, 'New group')),
    h('p', { class: 'section-label' }, 'People'),
    list
  );

  async function start(userId) {
    const current = state.me;
    try {
      const conv = await api.createPrivateChat(userId); // returns the existing chat if there is one
      if (state.me !== current) return;
      upsertConversation(conv);
      onOpened(conv.id);
    } catch (err) {
      if (state.me === current) toast(err.message);
    }
  }

  function update() {
    const users = otherUsers();
    replaceChildren(
      list,
      users.length
        ? users.map((u) =>
            h('li', { class: 'chat-row', tabindex: 0, onclick: () => start(u.id), onkeydown: (e) => e.key === 'Enter' && start(u.id) },
              avatar(u.displayName),
              h('div', { class: 'row-main' }, h('span', { class: 'row-title' }, u.displayName), h('span', { class: 'row-preview' }, `@${u.username}`))))
        : h('li', { class: 'empty' }, 'No other users yet')
    );
  }

  return { el, update };
}

/* ---------------- group chat ---------------- */

export function createNewGroupView({ onBack, onOpened }) {
  const selected = new Set();
  const nameInput = h('input', { class: 'group-name', placeholder: 'Group name', maxlength: 40 });
  const list = h('ul', { class: 'chat-list' });
  const counter = h('span', { class: 'muted' });
  const createBtn = h('button', { class: 'btn primary wide', onclick: create }, 'Create group');
  let forUser = null;

  const el = h(
    'section',
    { class: 'panel' },
    panelHeader('New group', onBack),
    h('div', { class: 'list-tools' }, nameInput),
    h('p', { class: 'section-label' }, 'Add members ', counter),
    list,
    h('div', { class: 'panel-footer' }, createBtn)
  );

  async function create() {
    const name = nameInput.value.trim();
    if (!name) return toast('Give the group a name');
    if (selected.size < 2) return toast('Pick at least 2 people');
    const current = state.me;
    createBtn.disabled = true;
    try {
      const conv = await api.createGroup(name, [...selected]);
      if (state.me !== current) return;
      upsertConversation(conv);
      nameInput.value = '';
      selected.clear();
      onOpened(conv.id);
    } catch (err) {
      if (state.me === current) toast(err.message);
    } finally {
      createBtn.disabled = false;
    }
  }

  function toggle(userId, checked) {
    if (checked) selected.add(userId);
    else selected.delete(userId);
    counter.textContent = selected.size ? `(${selected.size} selected)` : '';
  }

  function update() {
    if (state.me !== forUser) {
      forUser = state.me;
      selected.clear();
      nameInput.value = '';
      counter.textContent = '';
    }
    replaceChildren(
      list,
      otherUsers().map((u) =>
        h('li', {},
          h('label', { class: 'chat-row selectable' },
            h('input', { type: 'checkbox', checked: selected.has(u.id), onchange: (e) => toggle(u.id, e.target.checked) }),
            avatar(u.displayName, { size: 36 }),
            h('span', { class: 'row-title' }, u.displayName)))
      )
    );
  }

  return { el, update };
}

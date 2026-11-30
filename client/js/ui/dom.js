/**
 * dom.js — tiny helpers for building the page.
 *
 * h('div', { class: 'x', onclick: fn }, 'text', otherElement)
 *   → creates <div class="x">text ...</div>
 *
 * We ALWAYS put user text in with textContent (never innerHTML),
 * so a message like "<script>..." is shown as plain text and cannot run.
 */

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'class') {
      el.className = value;
    } else if (key === 'dataset') {
      Object.assign(el.dataset, value);
    } else if (key in el && typeof value !== 'string') {
      el[key] = value; // e.g. checked, disabled, value
    } else {
      el.setAttribute(key, value === true ? '' : value);
    }
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(el, children) {
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** Remove everything inside an element and put new children in. */
export function replaceChildren(el, ...children) {
  el.textContent = '';
  appendChildren(el, children);
}

/** "Sara Ahmed" → "SA" (for the round avatar). */
export function initials(name = '?') {
  return name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
}

/** Same name always gets the same colour. */
export function avatarColor(seed = '') {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 55% 45%)`;
}

export function avatar(name, { group = false, size = 44 } = {}) {
  return h(
    'div',
    { class: 'avatar', style: `--size:${size}px;background:${avatarColor(name)}` },
    group ? '👥' : initials(name)
  );
}

/** 14:05 for today, "Mon" this week, otherwise 30/11. */
export function shortTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  if (now - d < 6 * 24 * 3600 * 1000) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit' });
}

export function clockTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** A unique id. Works on plain http (crypto.randomUUID needs https). */
export function uuid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // variant
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/* ---------- a simple pop-up (modal) ---------- */

export function openModal({ title, body, actions = [] }) {
  const close = () => backdrop.remove();
  const backdrop = h(
    'div',
    { class: 'modal-backdrop', onclick: (e) => e.target === backdrop && close() },
    h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-label': title },
      h('h2', {}, title),
      body,
      h(
        'div',
        { class: 'modal-actions' },
        actions.map((a) =>
          h('button', { class: a.primary ? 'btn primary' : 'btn', onclick: () => a.onClick(close) }, a.label)
        )
      )
    )
  );
  document.body.append(backdrop);
  backdrop.querySelector('input')?.focus();
  return close;
}

/** Small message at the bottom of the screen that disappears by itself. */
export function toast(text) {
  const el = h('div', { class: 'toast' }, text);
  document.body.append(el);
  setTimeout(() => el.remove(), 2600);
}

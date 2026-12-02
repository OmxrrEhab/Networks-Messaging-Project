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

/**
 * WhatsApp-style presence line:
 *   "online" · "last seen today at 14:32" · "last seen yesterday at 09:10"
 *   "last seen Monday at 18:05" (this week) · "last seen 12 Mar 2026"
 */
export function lastSeenText(user) {
  if (!user) return '';
  if (user.online) return 'online';
  if (!user.lastSeen) return '';
  const d = new Date(user.lastSeen);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const at = `at ${clockTime(user.lastSeen)}`;
  if (d.toDateString() === today.toDateString()) return `last seen today ${at}`;
  if (d.toDateString() === yesterday.toDateString()) return `last seen yesterday ${at}`;
  if (today - d < 6 * 24 * 3600 * 1000) return `last seen ${d.toLocaleDateString([], { weekday: 'long' })} ${at}`;
  return `last seen ${d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`;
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

/**
 * Play the fade-in animation on an element again (e.g. a panel shown a 2nd time).
 * Removing the class, forcing a layout, then adding it back restarts the CSS animation.
 */
export function fadeIn(el) {
  el.classList.remove('fade-in');
  void el.offsetWidth; // forces the browser to notice the class was removed
  el.classList.add('fade-in');
}

/** Remove an element after its fade-out animation (or right away if there is none). */
function removeAfterFade(el, className) {
  el.classList.add(className);
  const done = () => el.remove();
  el.addEventListener('animationend', done, { once: true });
  setTimeout(done, 400); // safety net: reduced motion / animation never ran
}

export function openModal({ title, body, actions = [] }) {
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    removeAfterFade(backdrop, 'closing');
  };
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
  setTimeout(() => removeAfterFade(el, 'leaving'), 2400);
}

/* ---------- WhatsApp-style ticks on my messages ---------- */

// Fixed SVG drawings (no user text inside → safe to set as innerHTML).
const ONE_TICK = '<svg viewBox="0 0 16 11" width="16" height="11" aria-hidden="true"><path d="M1.5 6 4.8 9.3 11 2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TWO_TICKS = '<svg viewBox="0 0 16 11" width="16" height="11" aria-hidden="true"><path d="M1 6 4.3 9.3 10.5 2M7.6 8.6l.7.7L14.5 2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CLOCK = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 4.5V8l2.3 1.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

const TICK_SVG = { pending: CLOCK, sent: ONE_TICK, delivered: TWO_TICKS, read: TWO_TICKS };
const TICK_TITLE = {
  pending: 'Waiting to send',
  sent: 'Sent',
  delivered: 'Delivered',
  read: 'Read',
  failed: 'Not sent',
};

/** status = 'pending' | 'sent' | 'delivered' | 'read' | 'failed' (see deliveryStatus in store.js). */
export function tick(status) {
  const el = h('span', { class: `tick ${status}`, title: TICK_TITLE[status], 'aria-label': TICK_TITLE[status] });
  if (status === 'failed') el.textContent = '⚠️';
  else el.innerHTML = TICK_SVG[status] || '';
  return el;
}

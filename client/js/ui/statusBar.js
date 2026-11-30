/**
 * statusBar.js — the thin coloured bar at the top that shows the connection.
 *
 *   🟢 Online · WebSocket
 *   🟡 Connecting…
 *   🔴 Offline — 2 messages will be sent when you're back online
 */

import { h, replaceChildren } from './dom.js';

const TEXT = {
  online: 'Online',
  connecting: 'Connecting…',
  offline: 'Offline',
};

export function createStatusBar() {
  const el = h('div', { class: 'status-bar', role: 'status', 'aria-live': 'polite' });

  function update(state) {
    const { status, label } = state.connection;
    el.dataset.status = status;

    const waiting = state.outboxCount;
    const extra =
      waiting > 0
        ? ` — ${waiting} message${waiting > 1 ? 's' : ''} waiting to send`
        : status === 'offline'
          ? ' — new messages will sync when you reconnect'
          : '';

    replaceChildren(
      el,
      h('span', { class: 'dot' }),
      h('span', {}, TEXT[status] || status),
      status === 'online' && label ? h('span', { class: 'protocol' }, `· ${label}`) : null,
      h('span', { class: 'extra' }, extra)
    );
  }

  return { el, update };
}

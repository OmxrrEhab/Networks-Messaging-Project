/**
 * statusBar.js — the thin coloured bar at the top that shows the connection.
 *
 *   🟢 Online · WebSocket
 *   🟡 Connecting…
 *   🔴 Offline — 2 messages will be sent when you're back online
 */

import { h, replaceChildren } from './dom.js';
import { CONFIG } from '../config.js';

// Mock mode = a fake server INSIDE this browser. Tabs of this browser can chat,
// but another phone or laptop can never see these messages. Say so loudly.
const MOCK_WARNING =
  '⚠️ Demo mode: chats stay in this browser only. To chat between devices, run "cd server && npm start" ' +
  'on the laptop and open the address it prints on every device.';

const TEXT = {
  online: 'Online',
  connecting: 'Connecting…',
  offline: 'Offline',
};

export function createStatusBar() {
  const bar = h('div', { class: 'status-bar', role: 'status', 'aria-live': 'polite' });
  const el = h('div', {}, bar, CONFIG.MODE === 'mock' ? h('div', { class: 'mock-warning', role: 'note' }, MOCK_WARNING) : null);

  function update(state) {
    const { status, label } = state.connection;
    bar.dataset.status = status;

    const waiting = state.outboxCount;
    const extra =
      waiting > 0
        ? ` — ${waiting} message${waiting > 1 ? 's' : ''} waiting to send`
        : status === 'offline'
          ? ' — new messages will sync when you reconnect'
          : '';

    replaceChildren(
      bar,
      h('span', { class: 'dot' }),
      h('span', {}, TEXT[status] || status),
      status === 'online' && label ? h('span', { class: 'protocol' }, `· ${label}`) : null,
      h('span', { class: 'extra' }, extra)
    );
  }

  return { el, update };
}

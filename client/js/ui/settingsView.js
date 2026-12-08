/**
 * settingsView.js — profile, dark mode, protocol switch, performance numbers, logout.
 *
 * The protocol switch is how we demo/compare the two application-layer
 * protocols: change it here, send messages, and the table below shows
 * the round-trip time for each protocol.
 */

import { h, replaceChildren, avatar, toast } from './dom.js';
import { state } from '../store.js';
import { CONFIG } from '../config.js';
import { PROTOCOLS } from '../transport/transport.js';
import { getProtocol, switchProtocol, simulateDrop } from '../messaging.js';
import { metrics } from '../metrics.js';
import { mockBackend } from '../mockBackend.js';
import { getTheme, setTheme } from '../theme.js';
import * as p2p from '../p2p.js';

export function createSettingsView({ onBack, onLogout }) {
  const profile = h('div', { class: 'profile' });
  const protocolSelect = h(
    'select',
    { onchange: (e) => { switchProtocol(e.target.value); toast(`Switched to ${PROTOCOLS[e.target.value]}`); } },
    Object.entries(PROTOCOLS).map(([value, label]) => h('option', { value }, label))
  );
  const statsTable = h('table', { class: 'stats' });
  const p2pToggle = h('input', {
    type: 'checkbox',
    role: 'switch',
    'aria-label': 'Peer-to-peer',
    disabled: !p2p.isSupported(),
    onchange: (e) => {
      p2p.setEnabled(e.target.checked);
      toast(e.target.checked ? '⚡ P2P on — open a private chat with someone who also has it on' : 'P2P off — everything goes through the server');
    },
  });
  const darkToggle = h('input', {
    type: 'checkbox',
    role: 'switch',
    'aria-label': 'Dark mode',
    onchange: (e) => setTheme(e.target.checked ? 'dark' : 'light'),
  });

  const mockTools =
    CONFIG.MODE === 'mock'
      ? h('div', { class: 'card' },
          h('h3', {}, 'Testing tools (mock mode)'),
          h('button', { class: 'btn', onclick: () => simulateDrop(8) }, 'Simulate 8s disconnect'),
          h('button', { class: 'btn', onclick: () => { mockBackend.reset(); location.reload(); } }, 'Reset sample data'))
      : null;

  const el = h(
    'section',
    { class: 'panel settings' },
    h('header', { class: 'panel-header' },
      h('button', { class: 'icon-btn', 'aria-label': 'Back', onclick: onBack }, '←'),
      h('div', { class: 'title' }, h('h1', {}, 'Settings'))),
    h('div', { class: 'settings-body' },
      profile,
      h('div', { class: 'card' },
        h('label', { class: 'switch-row' },
          h('div', {},
            h('h3', {}, 'Dark mode'),
            h('p', { class: 'muted', style: 'margin:2px 0 0' }, 'Midnight when on, Ocean calm when off')),
          h('span', { class: 'switch' }, darkToggle, h('span', { class: 'track' })))),
      h('div', { class: 'card' },
        h('label', { class: 'switch-row' },
          h('div', {},
            h('h3', {}, '⚡ Peer-to-peer (private chats)'),
            h('p', { class: 'muted', style: 'margin:2px 0 0' },
              'Messages go straight to the other phone over WebRTC, not through the server. ',
              'Both phones must turn this on. Direct messages are kept only on the two phones.')),
          h('span', { class: 'switch' }, p2pToggle, h('span', { class: 'track' })))),
      h('div', { class: 'card' },
        h('h3', {}, 'Messaging protocol'),
        h('p', { class: 'muted' }, 'Both work with the same server. Switch to compare them.'),
        protocolSelect),
      h('div', { class: 'card' },
        h('h3', {}, 'Performance (this phone)'),
        h('p', { class: 'muted' }, 'RTT = time from Send until the server confirms (ack).'),
        statsTable,
        h('div', { class: 'row-buttons' },
          h('button', { class: 'btn', onclick: downloadCsv }, 'Download CSV'),
          h('button', { class: 'btn', onclick: () => { metrics.reset(); update(); } }, 'Reset'))),
      mockTools,
      h('button', { class: 'btn danger wide', onclick: onLogout }, 'Log out'),
      h('p', { class: 'muted center' }, `Mode: ${CONFIG.MODE}`))
  );

  function downloadCsv() {
    const blob = new Blob([metrics.toCsv()], { type: 'text/csv' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `metrics-${state.me?.username}-${Date.now()}.csv` });
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function update() {
    if (state.me) {
      replaceChildren(profile, avatar(state.me.displayName, { size: 56 }),
        h('div', {}, h('strong', {}, state.me.displayName), h('div', { class: 'muted' }, `@${state.me.username}`)));
    }
    protocolSelect.value = getProtocol();
    darkToggle.checked = getTheme() === 'dark';
    p2pToggle.checked = p2p.isEnabled();

    const rows = metrics.table();
    const fmt = (n) => (n < 1 ? n.toFixed(3) : n.toFixed(1));
    replaceChildren(
      statsTable,
      h('tr', {}, ['Measure', 'n', 'avg ms', 'p95 ms'].map((t) => h('th', {}, t))),
      rows.length
        ? rows.map((r) => h('tr', {}, h('td', {}, r.name), h('td', {}, r.count), h('td', {}, fmt(r.avg)), h('td', {}, fmt(r.p95))))
        : h('tr', {}, h('td', { colspan: 4, class: 'muted' }, 'Send some messages to see numbers'))
    );
  }

  return { el, update };
}

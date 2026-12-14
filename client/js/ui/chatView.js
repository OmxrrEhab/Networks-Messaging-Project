/**
 * chatView.js — one open conversation (private OR group).
 *
 *   ┌ header: ← back · avatar · name · members / “online” / “last seen …” · 🔒 · ℹ️
 *   │ messages (mine on the right, others on the left;
 *   │           in groups we also show WHO wrote each message)
 *   └ composer: text box + Send   (Enter = send, Shift+Enter = new line)
 *               🎤 when the box is empty → recording bar: 🗑 cancel · ● 0:07 · ➤ send
 *
 * The header and the message list are re-drawn on every store change,
 * but the text box is created once, so what you are typing is never lost.
 */

import { h, replaceChildren, avatar, avatarColor, clockTime, openModal, toast, tick, lastSeenText, fadeIn } from './dom.js';
import { state, conversationTitle, userName, messagesOf, addMessage, notify, deliveryStatus } from '../store.js';
import { api } from '../api.js';
import { e2e } from '../e2e.js';
import { sendText, sendVoice, setChatPinned } from '../messaging.js';
import { canRecord, secureUrl, startRecording, formatDuration, voicePlayer, forgetAllPlayers, MAX_VOICE_MS } from '../voice.js';

export function createChatView({ onBack, onUnavailable }) {
  let conversationId = null;
  let lastRenderedCount = 0;
  let lastRenderedMessageId = null;
  let scrollKey = null;
  let pendingScroll = null;
  let loadingHistory = false;
  // Every redraw rebuilds the bubbles, so a plain CSS animation would replay on
  // ALL of them. We remember WHEN each message first appeared: only new ones get
  // the fade (.enter), and a redraw in the middle of it (e.g. the ack arriving
  // 30 ms later) continues the fade where it was instead of restarting or cutting it.
  let firstSeen = new Map(); // messageId → time it first appeared on screen
  let openedAt = 0;
  const HISTORY_GRACE_MS = 800; // history arriving right after a chat opens doesn't count as new
  const FADE_MS = 240;          // same as --fade in styles.css

  const header = h('header', { class: 'panel-header chat-header' });
  const list = h('div', { class: 'messages', role: 'log', 'aria-live': 'polite' });
  const nearBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  list.addEventListener('scroll', rememberScroll, { passive: true });
  window.addEventListener('pagehide', rememberScroll);
  const input = h('textarea', {
    rows: 1,
    placeholder: 'Message',
    'aria-label': 'Message',
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        send();
      }
    },
    oninput: () => {
      autoGrow();
      showSendOrMic();
    },
  });
  const sendBtn = h('button', { class: 'send-btn', 'aria-label': 'Send', onclick: send }, '➤');
  // Like WhatsApp: an empty box shows 🎤, typing turns it into ➤.
  const micBtn = h('button', { class: 'send-btn mic-btn', type: 'button', 'aria-label': 'Record voice message', onclick: startVoice }, '🎤');
  const recTime = h('span', { class: 'rec-time' }, '0:00');
  const recordBar = h('div', { class: 'record-bar', hidden: true, role: 'status', 'aria-live': 'off' },
    h('button', { class: 'icon-btn rec-cancel', type: 'button', 'aria-label': 'Cancel recording', onclick: () => stopVoice(false) }, '🗑'),
    h('span', { class: 'rec-dot', 'aria-hidden': 'true' }),
    recTime,
    h('span', { class: 'rec-label' }, 'Recording…'),
    h('button', { class: 'send-btn', type: 'button', 'aria-label': 'Send voice message', onclick: () => stopVoice(true) }, '➤'));
  const lockHint = h('div', { class: 'lock-hint' });
  const composer = h('footer', { class: 'composer' }, input, sendBtn, micBtn, recordBar);
  let recording = null; // { controller, conversationId, timer } while the mic is on
  let opening = 0;
  let requestingMicrophone = false;

  const el = h('section', { class: 'panel chat' }, header, list, lockHint, composer);

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  }

  function send() {
    if (!conversationId || !input.value.trim()) return;
    if (!sendText(conversationId, input.value)) return;
    input.value = '';
    autoGrow();
    showSendOrMic();
    input.focus();
  }

  function showSendOrMic() {
    const typing = input.value.trim().length > 0;
    sendBtn.hidden = !typing;
    micBtn.hidden = typing;
  }

  /* ---------- voice messages ---------- */

  async function startVoice() {
    if (!conversationId || recording || requestingMicrophone) return;
    if (!canRecord()) return explainNoMicrophone();
    const forChat = conversationId;
    const version = opening;
    let controller;
    requestingMicrophone = true;
    try {
      controller = await startRecording(); // the browser asks for permission the first time
    } catch (err) {
      toast(err.name === 'NotAllowedError'
        ? 'Microphone blocked: allow it for this site in the browser settings'
        : `Can't use the microphone: ${err.message}`);
      return;
    } finally {
      requestingMicrophone = false;
    }
    if (opening !== version) return controller.cancel(); // chat changed while asking
    recording = { controller, conversationId: forChat, timer: null };
    composer.classList.add('recording');
    input.hidden = sendBtn.hidden = micBtn.hidden = true;
    recordBar.hidden = false;
    recTime.textContent = '0:00';
    recording.timer = setInterval(() => {
      const ms = controller.elapsed();
      recTime.textContent = formatDuration(ms);
      if (ms >= MAX_VOICE_MS) stopVoice(true); // longest allowed → send it
    }, 200);
  }

  /** send = true → stop and send; false → throw it away. */
  async function stopVoice(sendIt) {
    if (!recording) return;
    const { controller, conversationId: forChat, timer } = recording;
    recording = null;
    clearInterval(timer);
    composer.classList.remove('recording');
    recordBar.hidden = true;
    input.hidden = false;
    showSendOrMic();
    if (!sendIt) return controller.cancel();
    try {
      const user = state.me;
      const voice = await controller.stop();
      if (state.me !== user) return;
      if (voice.durationMs < 500) return toast('Too short: hold on a little longer'); // accidental tap
      sendVoice(forChat, voice);
    } catch (err) {
      toast(`Voice message not sent: ${err.message}`);
    }
  }

  function explainNoMicrophone() {
    const url = secureUrl();
    if (!url) return toast("This browser can't record audio");
    openModal({
      title: '🎤 Voice messages need the secure address',
      body: h('div', { class: 'modal-body' },
        h('p', {}, 'Use the secure address with a certificate trusted by your phone to enable the microphone.'),
        h('p', {}, h('a', { href: url }, url))),
      actions: [
        { label: 'Cancel', onClick: (close) => close() },
        { label: 'Open secure page', primary: true, onClick: () => { location.href = url; } },
      ],
    });
  }

  function rememberScroll() {
    if (!scrollKey || pendingScroll !== null || !list.clientHeight) return;
    try {
      if (nearBottom()) sessionStorage.removeItem(scrollKey);
      else sessionStorage.setItem(scrollKey, String(Math.max(0, list.scrollTop)));
    } catch { /* scroll restoration is optional when storage is unavailable */ }
  }

  /** Open a chat: draw it and load its history from the server. */
  async function show(id, { restoreScroll = false } = {}) {
    hide();
    conversationId = id;
    const user = state.me;
    const version = opening;
    scrollKey = `chat_scroll:${user.id}:${id}`;
    if (restoreScroll) {
      try {
        const saved = sessionStorage.getItem(scrollKey);
        if (saved !== null && Number.isFinite(Number(saved))) pendingScroll = Math.max(0, Number(saved));
      } catch { /* stay at the latest message */ }
    }
    loadingHistory = true;
    lastRenderedCount = 0;
    lastRenderedMessageId = null;
    firstSeen = new Map();
    openedAt = Date.now(); // the history appears with the chat's own fade, not bubble by bubble
    fadeIn(list);
    input.value = '';
    showSendOrMic();
    update();
    if (!restoreScroll && window.matchMedia('(min-width: 800px)').matches) input.focus({ preventScroll: true });
    try {
      const history = await api.getMessages(id);
      if (state.me !== user || opening !== version) return;
      history.forEach((m) => addMessage({ ...m, status: 'sent', via: undefined }));
    } catch (err) {
      if (state.me !== user || opening !== version) return;
      if (err.status === 403 || err.status === 404) onUnavailable(id);
      else if (state.connection.status === 'online') {
        toast(`Could not load history: ${err.message}`);
      }
    } finally {
      if (opening === version) {
        loadingHistory = false;
        if (pendingScroll !== null) notify();
      }
    }
  }

  function hide() {
    rememberScroll();
    opening++;
    stopVoice(false);
    forgetAllPlayers();
    conversationId = null;
    scrollKey = null;
    pendingScroll = null;
    loadingHistory = false;
  }

  /* ---------- header ---------- */

  function renderHeader(conv) {
    const title = conversationTitle(conv);
    const isGroup = conv.type === 'group';
    const locked = e2e.isEnabled(conv.id);
    // Private chat: "online" / "last seen today at 14:32" (like WhatsApp).
    // While WE are offline we can't know, so we show nothing rather than something stale.
    const other = isGroup ? null : state.users.get(conv.members.find((id) => id !== state.me.id));
    const presence = !isGroup && state.connection.status === 'online' ? lastSeenText(other) : '';
    const subtitle = isGroup
      ? conv.members.map((id) => (id === state.me.id ? 'You' : userName(id).split(' ')[0])).join(', ')
      : presence || 'Private chat';

    replaceChildren(
      header,
      h('button', { class: 'icon-btn back', 'aria-label': 'Back to chats', onclick: onBack }, '←'),
      avatar(title, { group: isGroup, size: 38 }),
      h('div', { class: 'title' }, h('h2', {}, title), h('span', { class: `subtitle${presence === 'online' ? ' online' : ''}` }, subtitle)),
      h('button', {
        class: `icon-btn${state.pins.has(conv.id) ? ' on' : ''}`,
        title: state.pins.has(conv.id) ? 'Unpin chat' : 'Pin chat to the top',
        'aria-label': state.pins.has(conv.id) ? 'Unpin chat' : 'Pin chat',
        'aria-pressed': String(state.pins.has(conv.id)),
        onclick: () => setChatPinned(conv.id, !state.pins.has(conv.id)),
      }, '📌'),
      h('button', {
        class: `icon-btn${locked ? ' on' : ''}`,
        title: locked ? 'Encryption ON' : 'Encryption OFF',
        'aria-label': 'Encryption settings',
        onclick: () => openEncryptionModal(conv),
      }, locked ? '🔒' : '🔓'),
      isGroup ? h('button', { class: 'icon-btn', 'aria-label': 'Group info', onclick: () => openGroupInfo(conv) }, 'ℹ️') : null
    );

    // ⚡ chip while a direct link to the other person is up (or coming up)
    const link = other ? state.p2p.get(other.id) : null;
    if (link) {
      header.querySelector('.subtitle').append(' ', h('span', {
        class: `p2p-chip ${link}`,
        title: link === 'open' ? 'Messages go directly to their phone (peer-to-peer)' : 'Opening a direct link…',
      }, link === 'open' ? '⚡ P2P' : '⚡ connecting…'));
    }

    lockHint.textContent = locked ? '🔒 Messages you send here are end-to-end encrypted' : '';
    lockHint.hidden = !locked;
  }

  /* ---------- messages ---------- */

  function renderMessage(msg, prev, isGroup) {
    const mine = msg.senderId === state.me.id;
    const sameSenderAsPrev = prev && prev.senderId === msg.senderId;
    const showName = isGroup && !mine && !sameSenderAsPrev;

    let body;
    // Voice: the player is made (and decrypted) once and re-used on every re-draw.
    const opened = msg.kind === 'voice' ? null : e2e.decrypt(msg);
    if (msg.kind === 'voice') {
      body = voicePlayer(msg, { mine });
    } else if (opened.ok) {
      body = h('div', { class: 'text' }, opened.text);
    } else {
      body = h(
        'div',
        { class: 'text locked' },
        opened.reason === 'no-key' ? '🔒 Encrypted message — tap 🔓 above and enter the chat secret' : '🔒 Cannot decrypt — wrong secret?'
      );
    }

    const now = Date.now();
    if (!firstSeen.has(msg.messageId)) {
      // history right after opening the chat: mark as "long ago" → no fade
      firstSeen.set(msg.messageId, now - openedAt > HISTORY_GRACE_MS ? now : 0);
    }
    const age = now - firstSeen.get(msg.messageId);
    const fading = age < FADE_MS;
    return h(
      'div',
      {
        class: `bubble-row ${mine ? 'mine' : 'theirs'}${sameSenderAsPrev ? ' grouped' : ''}${fading ? ' enter' : ''}`,
        style: fading && age > 0 ? `animation-delay:-${age}ms` : undefined, // resume, don't restart
      },
      h(
        'div',
        { class: 'bubble' },
        showName ? h('div', { class: 'sender', style: `color:${avatarColor(msg.senderName || '')}` }, msg.senderName || userName(msg.senderId)) : null,
        body,
        h(
          'div',
          { class: 'meta' },
          msg.via === 'p2p' && msg.serverTime == null ? h('span', { title: 'Sent peer-to-peer (not through the server)' }, '⚡') : null,
          msg.encrypted ? h('span', { title: 'End-to-end encrypted' }, '🔒') : null,
          h('span', {}, clockTime(msg.sentAt)),
          mine ? tick(deliveryStatus(msg)) : null
        )
      )
    );
  }

  function renderDaySeparator(ms) {
    const d = new Date(ms);
    const today = new Date();
    const label = d.toDateString() === today.toDateString() ? 'Today' : d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
    return h('div', { class: 'day-sep' }, h('span', {}, label));
  }

  function renderMessages(conv) {
    const msgs = messagesOf(conv.id);
    // Stay at the bottom if we were at the bottom (or it's a new message from me).
    const wasNearBottom = nearBottom();
    const previousTop = list.scrollTop;
    const lastMessage = msgs.at(-1);
    const iSentNew = msgs.length > lastRenderedCount && lastMessage?.messageId !== lastRenderedMessageId && lastMessage?.senderId === state.me.id;

    if (msgs.length === 0) {
      replaceChildren(list, h('div', { class: 'empty' }, 'No messages yet. Say hi 👋'));
    } else {
      const nodes = [];
      let lastDay = '';
      msgs.forEach((m, i) => {
        const day = new Date(m.sentAt).toDateString();
        if (day !== lastDay) {
          nodes.push(renderDaySeparator(m.sentAt));
          lastDay = day;
        }
        nodes.push(renderMessage(m, day === new Date(msgs[i - 1]?.sentAt).toDateString() ? msgs[i - 1] : null, conv.type === 'group'));
      });
      replaceChildren(list, nodes);
    }

    if (pendingScroll !== null) {
      if (!loadingHistory) {
        list.scrollTop = pendingScroll;
        pendingScroll = null;
      }
    } else if (wasNearBottom || iSentNew || lastRenderedCount === 0) {
      list.scrollTop = list.scrollHeight;
    } else {
      list.scrollTop = previousTop;
    }
    lastRenderedCount = msgs.length;
    lastRenderedMessageId = lastMessage?.messageId;
  }

  function update() {
    const conv = state.conversations.get(conversationId);
    if (!conv) {
      replaceChildren(header);
      replaceChildren(list, h('div', { class: 'empty' }, 'Choose a chat'));
      return;
    }
    renderHeader(conv);
    renderMessages(conv);
  }

  return { el, show, hide, update };
}

/* ---------- pop-ups ---------- */

function openEncryptionModal(conv) {
  const enabled = e2e.isEnabled(conv.id);
  const secret = h('input', { type: 'password', placeholder: 'Shared secret', autocomplete: 'off' });
  const show = h('label', { class: 'check' },
    h('input', { type: 'checkbox', onchange: (e) => { secret.type = e.target.checked ? 'text' : 'password'; } }),
    ' Show secret');

  const actions = [];
  if (enabled) {
    actions.push({
      label: 'Turn off',
      onClick: (close) => {
        e2e.removeSecret(conv.id);
        toast('Encryption turned off for this chat');
        close();
        refresh();
      },
    });
  }
  actions.push({ label: 'Cancel', onClick: (close) => close() });
  actions.push({
    label: enabled ? 'Change secret' : 'Turn on',
    primary: true,
    onClick: (close) => {
      if (secret.value.length < 4) return toast('Use at least 4 characters');
      e2e.setSecret(conv.id, secret.value);
      toast('🔒 Encryption ON for this chat');
      close();
      refresh();
    },
  });

  openModal({
    title: enabled ? '🔒 Encryption is ON' : '🔓 Turn on encryption',
    body: h(
      'div',
      { class: 'modal-body' },
      h('p', {}, 'Everyone in this chat must type the SAME secret on their own phone. ',
        'Messages are locked on your phone and unlocked on theirs — the server only sees scrambled text.'),
      h('p', { class: 'muted' }, 'Generate a random secret and share it in person. Keep previous secrets to reopen older messages after rotation.'),
      secret,
      show,
      h('button', { class: 'btn', type: 'button', onclick: () => {
        secret.value = e2e.generateSecret();
        secret.type = 'text';
        show.querySelector('input').checked = true;
        secret.select();
      } }, 'Generate secret')
    ),
    actions,
  });
}

function openGroupInfo(conv) {
  openModal({
    title: conv.name,
    body: h(
      'div',
      { class: 'modal-body' },
      h('p', { class: 'muted' }, `${conv.members.length} members`),
      h('ul', { class: 'member-list' },
        conv.members.map((id) =>
          h('li', {}, avatar(userName(id), { size: 32 }), h('span', {}, id === state.me.id ? `${userName(id)} (you)` : userName(id)))))
    ),
    actions: [{ label: 'Close', primary: true, onClick: (close) => close() }],
  });
}

/** Encryption changed → redraw everything (previews, locks, bubbles). */
function refresh() {
  notify();
}

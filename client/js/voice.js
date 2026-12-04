/**
 * voice.js — recording and playing voice messages.
 *
 * RECORDING uses the browser's MediaRecorder (Opus in WebM on Android/Chrome,
 * AAC in MP4 on iPhone). Browsers only give the microphone to SECURE pages
 * (https:// or localhost), so on http://<laptop-ip>:3000 we send the user to
 * the server's https door (https://<laptop-ip>:3443, see server/src/tls.js).
 *
 * SENDING: the recorded audio is turned into base64 text and travels as a
 * normal message with kind:'voice', mime and durationMs. So it gets everything
 * text messages have: outbox, no duplicates, ticks, and end-to-end encryption
 * (the base64 is encrypted exactly like text).
 *
 * PLAYING: the chat screen is re-drawn on every change, so a player can't live
 * inside one drawing. We keep ONE player per message here (audio + its little
 * UI), decode/decrypt it only once, and the chat just re-inserts it.
 */

import { h, toast } from './ui/dom.js';
import { e2e } from './e2e.js';

export const MAX_VOICE_MS = 2 * 60 * 1000; // same limit as the server
const BITRATE = 24000; // 24 kbit/s Opus/AAC: clear speech, ≈ 180 KB per minute

/* ---------------- recording ---------------- */

export const canRecord = () => !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);

/** The https:// address of this same page, if we're on plain http and the server has one. */
export function secureUrl() {
  if (location.protocol === 'https:' || !window.CHAT_HTTPS_PORT) return null;
  return `https://${location.hostname}:${window.CHAT_HTTPS_PORT}${location.pathname}${location.search}`;
}

function pickMime() {
  const options = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'];
  return options.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
}

/**
 * Start recording. Returns a controller:
 *   stop()    → Promise<{ base64, mime, durationMs }>
 *   cancel()  → throw the recording away
 *   elapsed() → ms since recording started
 */
export async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const mime = pickMime();
  const recorder = new MediaRecorder(stream, { ...(mime && { mimeType: mime }), audioBitsPerSecond: BITRATE });
  const chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const started = performance.now();
  recorder.start(250); // a chunk every 250 ms

  const release = () => stream.getTracks().forEach((t) => t.stop()); // turn the mic (and its red dot) off

  return {
    elapsed: () => performance.now() - started,
    cancel() {
      recorder.onstop = release;
      if (recorder.state !== 'inactive') recorder.stop();
      else release();
    },
    stop() {
      return new Promise((resolve, reject) => {
        recorder.onstop = async () => {
          release();
          const durationMs = Math.round(performance.now() - started);
          const type = recorder.mimeType || mime || 'audio/webm';
          const blob = new Blob(chunks, { type });
          if (blob.size === 0) return reject(new Error('Nothing was recorded'));
          resolve({ base64: await blobToBase64(blob), mime: type, durationMs: Math.min(durationMs, MAX_VOICE_MS) });
        };
        recorder.stop();
      });
    },
  };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64, type) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

/** "0:07", "1:23" */
export function formatDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* ---------------- playing ---------------- */

const players = new Map(); // messageId → { el, audio, url, key }
const MAX_PLAYERS = 60;    // keep memory small: forget the oldest players
let playing = null;        // only one voice message plays at a time

/**
 * The player element for a voice message (the same element every time the
 * chat is re-drawn, so playback isn't interrupted by new messages arriving).
 */
export function voicePlayer(msg, { mine }) {
  // Re-make the player if the message changed meaningfully (e.g. its secret was entered later).
  const key = `${msg.encrypted}|${msg.encrypted ? e2e.isEnabled(msg.conversationId) : ''}|${msg.text.length}`;
  const cached = players.get(msg.messageId);
  if (cached && cached.key === key) return cached.el;
  if (cached) forget(msg.messageId);

  const opened = e2e.decrypt(msg); // once per player, not on every re-draw
  if (!opened.ok) {
    const el = h('div', { class: 'voice locked' },
      opened.reason === 'no-key' ? '🔒 Encrypted voice message — tap 🔓 above and enter the chat secret' : '🔒 Cannot decrypt — wrong secret?');
    remember(msg.messageId, { el, key });
    return el;
  }

  let url;
  try {
    url = URL.createObjectURL(base64ToBlob(opened.text, msg.mime || 'audio/webm'));
  } catch {
    const el = h('div', { class: 'voice locked' }, '⚠️ Broken voice message');
    remember(msg.messageId, { el, key });
    return el;
  }

  const audio = new Audio();
  audio.preload = 'metadata';
  audio.src = url;
  const total = msg.durationMs || 0;

  const button = h('button', { class: 'voice-play', type: 'button', 'aria-label': 'Play voice message' }, '▶');
  const bar = h('input', {
    class: 'voice-bar', type: 'range', min: 0, max: 1000, value: 0, step: 1,
    'aria-label': 'Position in voice message',
  });
  const time = h('span', { class: 'voice-time' }, formatDuration(total));
  const el = h('div', { class: `voice${mine ? ' mine' : ''}` }, button, bar, time);

  const duration = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration * 1000 : total);
  const show = () => {
    const pos = audio.currentTime * 1000;
    bar.value = String(Math.round((pos / (duration() || 1)) * 1000));
    bar.style.setProperty('--progress', `${(bar.value / 10).toFixed(1)}%`);
    time.textContent = formatDuration(audio.paused && pos === 0 ? duration() : pos);
  };

  button.onclick = () => {
    if (audio.paused) {
      if (playing && playing !== audio) playing.pause();
      playing = audio;
      audio.play().catch(() => toast("This phone can't play this voice message format"));
    } else audio.pause();
  };
  bar.oninput = () => {
    const d = duration();
    if (d) audio.currentTime = ((bar.value / 1000) * d) / 1000;
    show();
  };
  audio.onplay = () => {
    button.textContent = '⏸';
    button.setAttribute('aria-label', 'Pause voice message');
    el.classList.add('playing');
  };
  audio.onpause = () => {
    button.textContent = '▶';
    button.setAttribute('aria-label', 'Play voice message');
    el.classList.remove('playing');
  };
  audio.ontimeupdate = show;
  audio.onended = () => {
    audio.currentTime = 0;
    show();
  };
  audio.onerror = () => {
    time.textContent = "can't play";
    button.disabled = true;
  };

  remember(msg.messageId, { el, audio, url, key });
  return el;
}

function remember(id, player) {
  players.set(id, player);
  while (players.size > MAX_PLAYERS) {
    const oldest = players.keys().next().value;
    if (players.get(oldest)?.audio === playing) break; // never drop the one that's playing
    forget(oldest);
  }
}

function forget(id) {
  const p = players.get(id);
  if (!p) return;
  p.audio?.pause();
  if (p.url) URL.revokeObjectURL(p.url);
  players.delete(id);
}

/** Logout: stop everything and free memory. */
export function forgetAllPlayers() {
  for (const id of [...players.keys()]) forget(id);
  playing = null;
}

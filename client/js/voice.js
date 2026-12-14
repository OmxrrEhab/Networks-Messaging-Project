/**
 * voice.js — recording and playing voice messages.
 *
 * RECORDING prefers AAC in MP4 and keeps browser-supported Opus fallbacks.
 * Browsers only give the microphone to SECURE pages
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
const RECORDING_TYPES = [
  'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm',
];

/* ---------------- recording ---------------- */

export const canRecord = () => !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);

/** The https:// address of this same page, if we're on plain http and the server has one. */
export function secureUrl() {
  if (location.protocol === 'https:' || !window.CHAT_HTTPS_PORT) return null;
  return `https://${location.hostname}:${window.CHAT_HTTPS_PORT}${location.pathname}${location.search}`;
}

function startSupportedRecorder(stream, onChunk, onError) {
  // Safari can offer both Opus/WebM and AAC/MP4. Prefer the format that the
  // native iOS player can decode directly, without guessing by user agent.
  const supported = RECORDING_TYPES.filter((type) => MediaRecorder.isTypeSupported?.(type));
  for (const mime of [...supported, '']) {
    let recorder;
    try {
      recorder = new MediaRecorder(stream, { ...(mime && { mimeType: mime }), audioBitsPerSecond: BITRATE });
      recorder.ondataavailable = (event) => { if (event.data.size) onChunk(event.data); };
      recorder.onerror = onError;
      recorder.start(250);
      return { recorder, mime };
    } catch (error) {
      // A recorder can still reject a format it advertised. Leave the mic
      // open for the next choice, and let other errors reach the caller.
      if (error.name !== 'NotSupportedError' || !mime) throw error;
      if (recorder) recorder.ondataavailable = recorder.onerror = null;
    }
  }
}

function audioMime(type) {
  if (typeof type !== 'string') return null;
  const container = type.split(';')[0].trim().toLowerCase();
  if (!/^audio\/[\w.+-]+$/.test(container) || container.length > 100) return null;
  const codecs = /;\s*codecs\s*=\s*"?([\w.+-]+(?:\s*,\s*[\w.+-]+)*)"?\s*(?:;|$)/i.exec(type)?.[1];
  // The wire format accepts an unquoted codec parameter. Keep the encoder's
  // codec declaration where present instead of relabelling recorded bytes.
  const mime = codecs ? `${container};codecs=${codecs.toLowerCase().replace(/\s+/g, '')}` : container;
  return mime.length <= 100 ? mime : container;
}

function recordedMime(recorderType, chunkType, requestedType) {
  const recorder = audioMime(recorderType);
  const chunk = audioMime(chunkType);
  // Some recorders declare a container first and put the codec on the output.
  if (recorder && chunk?.startsWith(`${recorder};`)) return chunk;
  const actual = recorder || chunk || audioMime(requestedType);
  if (!actual) throw new Error('No audio recording format was reported');
  return actual;
}

/**
 * Start recording. Returns a controller:
 *   stop()    → Promise<{ base64, mime, durationMs }>
 *   cancel()  → throw the recording away
 *   elapsed() → ms since recording started
 */
export async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const release = () => stream.getTracks().forEach((track) => track.stop());
  const chunks = [];
  let capture;
  let recordingError;
  try {
    capture = startSupportedRecorder(stream, (chunk) => chunks.push(chunk), (event) => {
      recordingError = event.error || new Error('Recording failed');
      release();
    });
  } catch (err) {
    release();
    throw err;
  }
  const { recorder, mime } = capture;
  const started = performance.now();

  return {
    elapsed: () => performance.now() - started,
    cancel() {
      recorder.onstop = release;
      if (recorder.state !== 'inactive') recorder.stop();
      else release();
    },
    stop() {
      return new Promise((resolve, reject) => {
        const finish = async () => {
          release();
          if (recordingError) return reject(recordingError);
          try {
            const durationMs = Math.round(performance.now() - started);
            if (!chunks.length) throw new Error('Nothing was recorded');
            const type = recordedMime(recorder.mimeType, chunks[0].type, mime);
            const blob = new Blob(chunks, { type });
            resolve({ base64: await blobToBase64(blob), mime: type, durationMs: Math.min(durationMs, MAX_VOICE_MS) });
          } catch (err) {
            reject(err);
          }
        };
        if (recorder.state === 'inactive') void finish();
        else {
          recorder.onstop = finish;
          recorder.stop();
        }
      });
    },
  };
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      resolve(dataUrl.slice(dataUrl.lastIndexOf(',') + 1));
    };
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

const players = new Map(); // messageId → { el, audio, decoded }
const MAX_PLAYERS = 60;    // keep memory small: forget the oldest players
let playing = null;        // only one decoded audio source is active at a time

/**
 * The player element for a voice message (the same element every time the
 * chat is re-drawn, so playback isn't interrupted by new messages arriving).
 */
export function voicePlayer(msg, { mine }) {
  const opened = e2e.decrypt(msg);
  const decoded = opened.ok ? opened.text : opened.reason;
  const cached = players.get(msg.messageId);
  if (cached?.decoded === decoded && cached.mime === msg.mime) return cached.el;
  if (cached) forget(msg.messageId);

  if (!opened.ok) {
    const el = h('div', { class: 'voice locked' },
      opened.reason === 'no-key' ? '🔒 Encrypted voice message — tap 🔓 above and enter the chat secret' : '🔒 Cannot decrypt — wrong secret?');
    remember(msg.messageId, { el, decoded, mime: msg.mime });
    return el;
  }

  const audio = new Audio();
  audio.preload = 'none';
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
      if (playing?.audio !== audio) {
        playing?.release();
        try {
          const url = URL.createObjectURL(base64ToBlob(decoded, msg.mime || 'audio/webm'));
          audio.src = url;
          playing = { audio, release: () => {
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
            URL.revokeObjectURL(url);
            playing = null;
          } };
        } catch {
          return toast('Broken voice message');
        }
      }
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

  remember(msg.messageId, { el, audio, decoded, mime: msg.mime });
  return el;
}

function remember(id, player) {
  players.set(id, player);
  while (players.size > MAX_PLAYERS) {
    const evict = [...players].find(([, candidate]) => !candidate.audio || candidate.audio !== playing?.audio);
    if (evict) forget(evict[0]);
  }
}

function forget(id) {
  const p = players.get(id);
  if (!p) return;
  if (p.audio && p.audio === playing?.audio) playing.release();
  players.delete(id);
}

/** Logout: stop everything and free memory. */
export function forgetAllPlayers() {
  playing?.release();
  players.clear();
}

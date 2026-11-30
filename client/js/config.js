/**
 * config.js — app settings in ONE place.
 *
 * MODE
 *   'mock' → no server needed. A fake backend lives inside the browser
 *            (see mockBackend.js). Open two tabs to chat between two users.
 *   'live' → talk to the real Node.js server (Person B + Person C).
 *
 * You can override the mode from the URL:
 *   http://<laptop-ip>:3000/?mock=1   → force mock
 *   http://<laptop-ip>:3000/?live=1   → force live
 */

const params = new URLSearchParams(location.search);

function pickMode() {
  if (params.has('mock')) return 'mock';
  if (params.has('live')) return 'live';
  return 'mock'; // ← change to 'live' once the server is ready
}

export const CONFIG = {
  MODE: pickMode(),

  // Which application-layer protocol to use for live messages.
  // 'ws'  = WebSocket
  // 'sse' = HTTP POST (send) + Server-Sent Events (receive)
  // The user can switch this in Settings; the choice is saved per device.
  DEFAULT_PROTOCOL: 'ws',

  // The server serves this page, so the API lives on the same host:port.
  API_BASE: '/api',
  WS_PATH: '/ws',
  SSE_PATH: '/sse',

  // How long to wait for the server's "ack" before we resend a message.
  ACK_TIMEOUT_MS: 5000,

  // Reconnect back-off (WebSocket). Starts at MIN, doubles up to MAX.
  RECONNECT_MIN_MS: 500,
  RECONNECT_MAX_MS: 8000,
};

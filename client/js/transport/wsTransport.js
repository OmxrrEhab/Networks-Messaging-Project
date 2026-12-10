/**
 * A browser WebSocket's readyState does not prove that the server is reachable.
 * Verify the path on open and on resume, and keep one bounded attempt at a time.
 */

import { CONFIG } from '../config.js';
import { BaseTransport } from './baseTransport.js';
import { reportTransport } from './diagnostics.js';
import { uuid } from '../ui/dom.js';

const clientId = uuid(); // One ID per document, including across protocol switches.
const HANDSHAKE_TIMEOUT_MS = 4000;
const PROBE_TIMEOUT_MS = 900;
const HEARTBEAT_MS = 10000;
const WAKE_CHECK_MS = 1000;
const SUSPENSION_GAP_MS = 2500;
const WAKE_COALESCE_MS = 500;
const WINDOW_LIFECYCLE_EVENTS = ['focus', 'pagehide', 'pageshow'];

export class WebSocketTransport extends BaseTransport {
  constructor(userId) {
    super();
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const query = new URLSearchParams({ user: userId, clientId });
    this.url = `${scheme}://${location.host}${CONFIG.WS_PATH}?${query}`;
    this.label = 'WebSocket';
    this.protocol = 'ws';
    this.onAttemptFailed = () => {};
    this.connection = null;
    this.retryDelay = CONFIG.RECONNECT_MIN_MS;
    this.retryTimer = null;
    this.stopped = true;
    this.recoveryUsed = false;
    this.lastRecoveryAt = -Infinity;
    this.onNetworkChange = (event) => {
      this.reportedOnline = navigator.onLine;
      if (event.type === 'online' && !this.networkOffline) this.recover();
      else this.setNetworkOffline(event.type === 'offline');
    };
    this.onLifecycle = (event) => {
      if (event.type === 'pagehide' || document.visibilityState === 'hidden') {
        this.wasHidden = true;
        this.recoveryUsed = false;
      } else if (event.type !== 'pageshow' || event.persisted) {
        const now = Date.now();
        if (this.wasHidden || now - this.lastTick > SUSPENSION_GAP_MS) {
          this.recoveryUsed = false;
          this.lastRecoveryAt = -Infinity;
        }
        this.wasHidden = false;
        this.lastTick = now;
        this.recover();
      }
    };
  }

  connect() {
    if (!this.stopped) return;
    this.stopped = false;
    this.reportedOnline = navigator.onLine;
    this.networkOffline = this.reportedOnline === false;
    this.wasHidden = document.visibilityState === 'hidden';
    window.addEventListener('online', this.onNetworkChange);
    window.addEventListener('offline', this.onNetworkChange);
    document.addEventListener('visibilitychange', this.onLifecycle);
    for (const event of WINDOW_LIFECYCLE_EVENTS) window.addEventListener(event, this.onLifecycle);
    this.lastTick = Date.now();
    this.wakeTimer = setInterval(() => this.checkLiveness(), WAKE_CHECK_MS);
    this.openSocket();
  }

  openSocket() {
    if (this.stopped || this.networkOffline) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retireConnection();
    this.setStatus('connecting');
    reportTransport('websocket-attempt');
    let socket;
    try {
      socket = new WebSocket(this.url);
    } catch {
      this.setStatus('offline');
      reportTransport('websocket-failure', { reason: 'constructor' });
      this.onAttemptFailed();
      this.scheduleReconnect();
      return;
    }

    const connection = { socket, startedAt: Date.now(), lastPong: 0, verified: false, probe: null, deadline: null };
    this.connection = connection;
    connection.deadline = setTimeout(() => this.fail(connection, 'handshake-timeout'), HANDSHAKE_TIMEOUT_MS);
    socket.onopen = () => this.probe(connection);
    socket.onmessage = ({ data }) => {
      if (this.connection !== connection) return;
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        console.warn('[ws] ignored a frame that is not JSON');
        return;
      }
      if (frame?.type === 'pong') this.receivePong(connection, frame.requestId);
      else this.receive(frame);
    };
    socket.onclose = ({ code }) => {
      if (this.connection !== connection) return;
      if (code === 4001) {
        reportTransport('websocket-session-ended', { code });
        this.disconnect();
        this.onFrame({ type: 'sessionExpired' });
      } else {
        this.fail(connection, 'close', code);
      }
    };
    socket.onerror = () => this.fail(connection, 'error');
  }

  probe(connection, resuming = false) {
    if (this.connection !== connection || connection.probe) return;
    clearTimeout(connection.deadline); // The handshake has finished.
    const requestId = uuid();
    connection.probe = { requestId, expiresAt: Date.now() + PROBE_TIMEOUT_MS, resuming };
    connection.deadline = setTimeout(() => this.fail(connection, 'probe-timeout'), PROBE_TIMEOUT_MS);
    try {
      connection.socket.send(JSON.stringify({ type: 'ping', requestId }));
    } catch {
      this.fail(connection, 'probe-send');
    }
  }

  receivePong(connection, requestId) {
    const { probe } = connection;
    if (!probe || probe.requestId !== requestId) return;
    if (Date.now() >= probe.expiresAt) return this.fail(connection, 'probe-timeout');
    clearTimeout(connection.deadline);
    connection.probe = null;
    connection.lastPong = Date.now();
    connection.verified = true;
    this.recoveryUsed = false;
    this.retryDelay = CONFIG.RECONNECT_MIN_MS;
    if (this.status !== 'online') reportTransport('websocket-verified');
    this.setStatus('online');
  }

  recover() {
    if (this.stopped || this.networkOffline || document.visibilityState === 'hidden' || this.recoveryUsed) return;
    const now = Date.now();
    const connection = this.connection;
    if (now - this.lastRecoveryAt < WAKE_COALESCE_MS) return;
    if (connection?.socket.readyState === WebSocket.CONNECTING && now - connection.startedAt < WAKE_COALESCE_MS) return;

    this.lastRecoveryAt = now;
    this.recoveryUsed = true; // Subsequent wake signals keep the normal backoff after a failed attempt.
    if (connection?.socket.readyState === WebSocket.OPEN && !connection.probe) {
      this.setStatus('connecting');
      this.probe(connection, true);
    } else if (connection?.probe && now < connection.probe.expiresAt) {
      // A recent probe can answer this wake event too. Replace immediately if it fails.
      this.setStatus('connecting');
      connection.probe.resuming = true;
    } else {
      this.openSocket();
    }
  }

  checkLiveness() {
    const now = Date.now();
    const hidden = document.visibilityState === 'hidden';
    const resumed = !hidden && (this.wasHidden || now - this.lastTick > SUSPENSION_GAP_MS);
    this.wasHidden = hidden;
    this.lastTick = now;
    if (resumed) this.recoveryUsed = false;
    if (navigator.onLine !== this.reportedOnline) {
      this.reportedOnline = navigator.onLine;
      this.setNetworkOffline(this.reportedOnline === false);
    }
    if (this.networkOffline || hidden) return;
    if (resumed) {
      // A sleeping browser may deliver no focus or visibility event.
      this.recover();
    } else if (this.status === 'online' && this.connection && now - this.connection.lastPong >= HEARTBEAT_MS) {
      this.probe(this.connection);
    }
  }

  setNetworkOffline(offline) {
    if (this.networkOffline === offline) return;
    this.networkOffline = offline;
    reportTransport('browser-network-change', { offline });
    this.recoveryUsed = false;
    this.lastRecoveryAt = -Infinity;
    if (offline) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
      this.retireConnection();
      this.setStatus('offline');
    } else {
      this.recover();
    }
  }

  fail(connection, reason, code) {
    if (this.connection !== connection) return;
    const replaceNow = connection.probe?.resuming;
    reportTransport('websocket-failure', {
      reason, code, readyState: connection.socket.readyState, elapsedMs: Date.now() - connection.startedAt,
    });
    this.retireConnection();
    this.setStatus('offline');
    // A failed probe on a previously verified socket gets an immediate retry.
    // Count failures of fresh attempts toward the alternate transport instead.
    if (!connection.verified && !this.networkOffline && navigator.onLine !== false) this.onAttemptFailed();
    if (replaceNow) this.openSocket();
    else this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.stopped || this.networkOffline || this.retryTimer !== null) return;
    reportTransport('websocket-retry-scheduled', { delayMs: this.retryDelay });
    this.retryTimer = setTimeout(() => this.openSocket(), this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, CONFIG.RECONNECT_MAX_MS);
  }

  retireConnection() {
    const connection = this.connection;
    if (!connection) return;
    this.connection = null;
    clearTimeout(connection.deadline);
    const { socket } = connection;
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    if (socket.readyState < WebSocket.CLOSING) socket.close();
    this.failAllPending('Connection lost');
  }

  send(frame) {
    return this.sendFrame(frame, frame.payload.messageId);
  }

  sendSignal(frame) {
    return this.sendFrame(frame);
  }

  sendReceipt(frame) {
    const requestId = uuid();
    return this.sendFrame({ ...frame, requestId }, requestId);
  }

  async sendFrame(frame, requestId) {
    const connection = this.connection;
    if (this.status !== 'online' || connection?.socket.readyState !== WebSocket.OPEN) throw new Error('Not connected');
    const data = JSON.stringify(frame);
    const ack = requestId && this.waitForAck(requestId);
    try {
      connection.socket.send(data);
    } catch (err) {
      this.fail(connection, 'send');
      if (!ack) throw err;
    }
    return ack;
  }

  disconnect() {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    clearInterval(this.wakeTimer);
    window.removeEventListener('online', this.onNetworkChange);
    window.removeEventListener('offline', this.onNetworkChange);
    document.removeEventListener('visibilitychange', this.onLifecycle);
    for (const event of WINDOW_LIFECYCLE_EVENTS) window.removeEventListener(event, this.onLifecycle);
    this.retireConnection();
    this.setStatus('offline');
  }
}

/**
 * sseTransport.js — Protocol 2: HTTP POST + Server-Sent Events (SSE).
 *
 * Two one-way roads instead of one two-way road:
 *   SENDING   → a normal HTTP POST for every message.
 *               The HTTP response body IS the ack.
 *   RECEIVING ← one long-lived HTTP GET (/sse). The server keeps it open
 *               and writes "data: {...json...}\n\n" whenever something happens.
 *
 * The browser's EventSource reconnects by itself if the stream breaks,
 * so we only need to show the status.
 *
 * Frame format is the SAME as the WebSocket one (see wsTransport.js),
 * so the server can reuse its routing code for both protocols.
 */

import { CONFIG } from '../config.js';
import { BaseTransport, permanentError } from './baseTransport.js';

export class SseTransport extends BaseTransport {
  constructor(token) {
    super();
    this.token = token;
    this.label = 'HTTP POST + SSE';
    this.source = null;
  }

  connect() {
    this.setStatus('connecting');
    const url = `${CONFIG.SSE_PATH}?token=${encodeURIComponent(this.token)}`;
    const source = new EventSource(url); // (EventSource cannot send headers → token goes in the URL)
    this.source = source;

    source.onopen = () => this.setStatus('online');

    // Server sends plain "data:" lines (no custom event name) → 'message' event.
    source.onmessage = (event) => {
      try {
        this.receive(JSON.parse(event.data));
      } catch {
        console.warn('[sse] ignored a frame that is not JSON:', event.data);
      }
    };

    source.onerror = () => {
      // readyState CONNECTING = the browser is already retrying by itself.
      // readyState CLOSED     = it gave up (e.g. 401) → we retry ourselves.
      this.setStatus(source.readyState === EventSource.CLOSED ? 'offline' : 'connecting');
      if (source.readyState === EventSource.CLOSED && this.source === source) {
        setTimeout(() => this.source === source && this.connect(), CONFIG.RECONNECT_MAX_MS);
      }
    };
  }

  reconnectNow() {
    if (this.source && this.source.readyState === EventSource.CLOSED) this.connect();
  }

  async send(frame) {
    if (this.status !== 'online') throw new Error('Not connected');

    // Abort the request if the server does not answer in time.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CONFIG.ACK_TIMEOUT_MS);
    try {
      const res = await fetch(`${CONFIG.API_BASE}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
        body: JSON.stringify(frame),
        signal: controller.signal,
      });
      if (res.status >= 400 && res.status < 500 && res.status !== 401) {
        // 4xx = the server understood and said NO → do not retry
        const body = await res.json().catch(() => ({}));
        throw permanentError(body.error || `Rejected (${res.status})`);
      }
      if (!res.ok) throw new Error(`Server error ${res.status}`);
      return await res.json(); // { type:'ack', messageId, serverTime }
    } finally {
      clearTimeout(timer);
    }
  }

  /** POST /api/receipt — "I got / I saw these messages". */
  sendReceipt(frame) {
    return this.post('/receipt', frame);
  }

  /** POST /api/signal — P2P signaling (offer / answer / candidates), relayed by the server. */
  sendSignal(frame) {
    return this.post('/signal', frame);
  }

  async post(path, frame) {
    if (this.status !== 'online') throw new Error('Not connected');
    const res = await fetch(`${CONFIG.API_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
      body: JSON.stringify(frame),
    });
    if (!res.ok) throw new Error(`${path} failed (${res.status})`);
  }

  disconnect() {
    const source = this.source;
    this.source = null;
    source?.close();
    this.setStatus('offline');
  }
}

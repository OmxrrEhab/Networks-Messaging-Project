/**
 * wsTransport.js — Protocol 1: WebSocket.
 *
 * Picture a phone call that stays open: one TCP connection, both sides
 * can talk at any time. Each "sentence" is one JSON text frame.
 *
 *   phone → server : { type:'message', payload:{...message} }
 *   server → phone : { type:'ack', messageId, serverTime }
 *   server → phone : { type:'message', payload:{...} }        (someone else's message)
 *   server → phone : { type:'conversation', payload:{...} }   (you were added to a chat)
 *   phone → server : { type:'receipt', status, conversationId, messageIds }  (I got / saw these)
 *   server → phone : { type:'receipt', status, conversationId, messageIds, userId }
 *
 * If the connection drops we try again after 0.5s, 1s, 2s, 4s, 8s, 8s...
 * ("exponential back-off") so we don't flood the server.
 */

import { CONFIG } from '../config.js';
import { BaseTransport } from './baseTransport.js';
import { uuid } from '../ui/dom.js';

export class WebSocketTransport extends BaseTransport {
  constructor(userId) {
    super();
    this.userId = userId;
    this.label = 'WebSocket';
    this.socket = null;
    this.retryDelay = CONFIG.RECONNECT_MIN_MS;
    this.retryTimer = null;
    this.stopped = false;
  }

  connect() {
    this.stopped = false;
    this.setStatus('connecting');
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${scheme}://${location.host}${CONFIG.WS_PATH}?user=${encodeURIComponent(this.userId)}`;

    const socket = new WebSocket(url);
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.retryDelay = CONFIG.RECONNECT_MIN_MS; // reset back-off after a good connection
      this.setStatus('online');
    };

    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        console.warn('[ws] ignored a frame that is not JSON:', event.data);
        return;
      }
      this.receive(frame);
    };

    socket.onclose = (event) => {
      if (this.socket !== socket) return; // an old socket we already replaced
      this.setStatus('offline');
      if (event.code === 4001) return this.onFrame({ type: 'sessionExpired' });
      this.scheduleReconnect();
    };

    socket.onerror = () => socket.close(); // onclose will handle the retry
  }

  scheduleReconnect() {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, CONFIG.RECONNECT_MAX_MS);
  }

  /** Reconnect right now (e.g. the phone screen was turned back on). */
  reconnectNow() {
    if (this.stopped || this.status === 'online' || this.status === 'connecting') return;
    clearTimeout(this.retryTimer);
    this.connect();
  }

  send(frame) {
    return this.sendFrame(frame, frame.payload.messageId);
  }

  /** P2P signaling (offer / answer / candidates), relayed by the server. */
  sendSignal(frame) {
    return this.sendFrame(frame);
  }

  /** Wait for confirmation so a lost receipt can be retried. */
  sendReceipt(frame) {
    const requestId = uuid();
    return this.sendFrame({ ...frame, requestId }, requestId);
  }

  async sendFrame(frame, requestId) {
    if (this.status !== 'online' || this.socket?.readyState !== WebSocket.OPEN) throw new Error('Not connected');
    const data = JSON.stringify(frame);
    const ack = requestId && this.waitForAck(requestId);
    try {
      this.socket.send(data);
    } catch (err) {
      if (!ack) throw err;
      this.failAllPending(err.message);
    }
    return ack;
  }

  disconnect() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.setStatus('offline');
  }
}

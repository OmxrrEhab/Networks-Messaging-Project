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

export class WebSocketTransport extends BaseTransport {
  constructor(token) {
    super();
    this.token = token;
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
    const url = `${scheme}://${location.host}${CONFIG.WS_PATH}?token=${encodeURIComponent(this.token)}`;

    const socket = new WebSocket(url);
    this.socket = socket;

    socket.onopen = () => {
      this.retryDelay = CONFIG.RECONNECT_MIN_MS; // reset back-off after a good connection
      this.setStatus('online');
    };

    socket.onmessage = (event) => {
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        console.warn('[ws] ignored a frame that is not JSON:', event.data);
        return;
      }
      this.receive(frame);
    };

    socket.onclose = () => {
      if (this.socket !== socket) return; // an old socket we already replaced
      this.setStatus('offline');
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
    if (this.status !== 'online' || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Not connected'));
    }
    const ackPromise = this.waitForAck(frame.payload.messageId);
    this.socket.send(JSON.stringify(frame));
    return ackPromise;
  }

  /** P2P signaling (offer / answer / candidates), relayed by the server. */
  sendSignal(frame) {
    return this.sendReceipt(frame);
  }

  /** Receipts need no ack: if they get lost, the phone sends them again later. */
  sendReceipt(frame) {
    if (this.status !== 'online' || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('Not connected'));
    }
    this.socket.send(JSON.stringify(frame));
    return Promise.resolve();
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

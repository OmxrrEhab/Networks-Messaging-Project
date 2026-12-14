/**
 * baseTransport.js — code shared by every transport (see transport.js for the big picture).
 */

import { CONFIG } from '../config.js';

/**
 * Shared base class: keeps track of messages waiting for an ack,
 * and rejects them if the server is too slow.
 */
export class BaseTransport {
  constructor() {
    this.onFrame = () => {};
    this.onStatus = () => {};
    this.status = 'offline';
    this.pending = new Map(); // messageId → { resolve, reject, timer }
  }

  setStatus(status) {
    if (status === this.status) return;
    this.status = status;
    this.onStatus(status);
    // If the pipe broke, every message still waiting will never get an ack
    // on this connection → fail them now; messaging.js will resend later.
    if (status === 'offline') this.failAllPending('Connection lost');
  }

  /** Remember a sent message and wait for its ack. */
  waitForAck(messageId) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(messageId);
        reject(new Error('No ack (timeout)'));
      }, CONFIG.ACK_TIMEOUT_MS);
      this.pending.set(messageId, { resolve, reject, timer });
    });
  }

  /** Called when an ack frame arrives from the server. */
  handleAck(ack, id = ack.messageId) {
    const waiting = this.pending.get(id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(id);
    waiting.resolve(ack);
  }

  /** Called when the server REFUSES a message ({type:'nack', messageId, error}). */
  handleNack(nack) {
    const waiting = this.pending.get(nack.messageId);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(nack.messageId);
    const error = nack.error || 'Rejected by server';
    waiting.reject(nack.status === 429 || nack.status >= 500 ? new Error(error) : permanentError(error));
  }

  failAllPending(reason) {
    for (const [, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error(reason));
    }
    this.pending.clear();
  }

  /** Every incoming frame goes through here: acks are handled, the rest go to the app. */
  receive(frame) {
    if (!frame || typeof frame !== 'object') return;
    if (frame.type === 'ack') this.handleAck(frame);
    else if (frame.type === 'receiptAck') this.handleAck(frame, frame.requestId);
    else if (frame.type === 'nack') this.handleNack(frame);
    else this.onFrame(frame);
  }
}

/** An error that will happen again if we retry (so: do not retry). */
export function permanentError(message) {
  const err = new Error(message);
  err.permanent = true;
  return err;
}

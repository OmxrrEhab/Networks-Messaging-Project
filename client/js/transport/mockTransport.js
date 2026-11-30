/**
 * mockTransport.js — a fake pipe for testing without the real server.
 *
 * - send()  → stores the message in mockBackend and returns its ack
 *             (after a tiny delay that is a bit different for each
 *             protocol, just so the stats screen shows something)
 * - pushes  → arrive from other tabs through mockBackend.subscribe()
 *
 * simulateDrop(seconds) pretends the Wi-Fi died. While "offline":
 *   - pushes from other tabs are LOST (like a real broken connection)
 *   - your sends fail and wait in the outbox
 * When it comes back, messaging.js asks for missed messages and
 * resends the outbox — exactly what must happen with the real server.
 */

import { BaseTransport, permanentError } from './baseTransport.js';
import { mockBackend } from '../mockBackend.js';

export class MockTransport extends BaseTransport {
  constructor(token, protocol) {
    super();
    this.token = token;
    this.protocol = protocol;
    this.label = `${protocol === 'sse' ? 'HTTP POST + SSE' : 'WebSocket'} (mock)`;
    this.unsubscribe = null;
    this.dropTimer = null;
  }

  connect() {
    this.setStatus('connecting');
    setTimeout(() => {
      if (this.dropTimer) return; // still "broken"
      this.unsubscribe?.();
      this.unsubscribe = mockBackend.subscribe((frame) => {
        if (this.status !== 'online') return; // offline → this push is lost
        if (frame.type === 'message' && !this.isMember(frame.payload.conversationId)) return;
        if (frame.type === 'receipt' && !this.isMember(frame.conversationId)) return;
        if (frame.type === 'conversation' && !frame.payload.members.includes(this.token)) return;
        this.receive(frame);
      });
      this.setStatus('online');
    }, 300);
  }

  isMember(conversationId) {
    try {
      return mockBackend.listConversations(this.token).some((c) => c.id === conversationId);
    } catch {
      return false;
    }
  }

  send(frame) {
    if (this.status !== 'online') return Promise.reject(new Error('Not connected'));
    const delay = this.protocol === 'sse' ? 40 + Math.random() * 40 : 10 + Math.random() * 20;
    return new Promise((resolve, reject) =>
      setTimeout(() => {
        try {
          resolve(mockBackend.storeMessage(this.token, frame.payload));
        } catch (err) {
          reject(permanentError(err.message)); // the fake server said NO
        }
      }, delay)
    );
  }

  sendReceipt(frame) {
    if (this.status !== 'online') return Promise.reject(new Error('Not connected'));
    return new Promise((resolve, reject) =>
      setTimeout(() => {
        try {
          mockBackend.storeReceipt(this.token, frame);
          resolve();
        } catch (err) {
          reject(err);
        }
      }, 20)
    );
  }

  /** Pretend the connection is lost for a few seconds. */
  simulateDrop(seconds = 5) {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.setStatus('offline');
    clearTimeout(this.dropTimer);
    this.dropTimer = setTimeout(() => {
      this.dropTimer = null;
      this.connect();
    }, seconds * 1000);
  }

  reconnectNow() {}

  disconnect() {
    clearTimeout(this.dropTimer);
    this.dropTimer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.setStatus('offline');
  }
}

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
import { mockBackend, HEARTBEAT_MS } from '../mockBackend.js';
import { uuid } from '../ui/dom.js';

export class MockTransport extends BaseTransport {
  constructor(token, protocol) {
    super();
    this.token = token;
    this.protocol = protocol;
    this.label = `${protocol === 'sse' ? 'HTTP POST + SSE' : 'WebSocket'} (mock)`;
    this.unsubscribe = null;
    this.dropTimer = null;
    this.connectTimer = null;
    this.tabId = uuid();          // this tab = one "connection" for presence
    this.heartbeatTimer = null;
    this.onPageHide = () => mockBackend.leave(this.token, this.tabId); // tab closed → offline
  }

  connect() {
    this.setStatus('connecting');
    clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      if (this.dropTimer) return; // still "broken"
      this.unsubscribe?.();
      this.unsubscribe = mockBackend.subscribe((frame) => {
        if (this.status !== 'online') return; // offline → this push is lost
        if (frame.type === 'message' && !this.isMember(frame.payload.conversationId)) return;
        if (frame.type === 'receipt' && !this.isMember(frame.conversationId)) return;
        if (frame.type === 'signal' && frame.to !== this.token) return;
        if (frame.type === 'pin' && frame.userId !== this.token) return;
        if (frame.type === 'conversation' && !frame.payload.members.includes(this.token)) return;
        this.receive(frame);
      });
      this.startPresence();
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

  /** P2P signaling between tabs (the real WebRTC link then connects the two tabs directly). */
  sendSignal(frame) {
    if (this.status !== 'online') return Promise.reject(new Error('Not connected'));
    mockBackend.signal(this.token, frame);
    return Promise.resolve();
  }

  /**
   * Like a real server seeing an open connection: beat regularly so others
   * see us "online". Each beat also re-checks everyone else, so a tab that
   * crashed (no goodbye) turns into "last seen ..." for us.
   */
  startPresence() {
    this.stopPresence(false);
    window.addEventListener('pagehide', this.onPageHide);
    const beat = () => {
      mockBackend.heartbeat(this.token, this.tabId);
      for (const u of mockBackend.listUsers()) {
        this.receive({ type: 'presence', userId: u.id, online: u.online, lastSeen: u.lastSeen });
      }
    };
    beat();
    this.heartbeatTimer = setInterval(beat, HEARTBEAT_MS);
  }

  stopPresence(leave = true) {
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    window.removeEventListener('pagehide', this.onPageHide);
    if (leave) mockBackend.leave(this.token, this.tabId);
  }

  /** Pretend the connection is lost for a few seconds. */
  simulateDrop(seconds = 5) {
    this.stopPresence();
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
    clearTimeout(this.connectTimer);
    this.stopPresence();
    clearTimeout(this.dropTimer);
    this.dropTimer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.setStatus('offline');
  }
}

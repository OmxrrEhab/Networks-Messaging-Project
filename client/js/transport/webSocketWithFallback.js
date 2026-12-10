import { reportTransport } from './diagnostics.js';
import { SseTransport } from './sseTransport.js';
import { WebSocketTransport } from './wsTransport.js';

const FAILURES_BEFORE_FALLBACK = 2;

/** Keep messaging available if the browser cannot reopen a WebSocket. */
export class WebSocketWithFallback {
  constructor(userId) {
    this.userId = userId;
    this.primary = new WebSocketTransport(userId);
    this.active = this.primary;
    this.fallback = null;
    this.failures = 0;
    this.stopped = true;
    this.onStatus = () => {};
    this.onFrame = () => {};

    this.primary.onStatus = (status) => {
      if (this.stopped) return;
      if (status === 'online') {
        this.failures = 0;
        this.active = this.primary;
        if (this.fallback) {
          reportTransport('websocket-restored');
          this.closeFallback();
        }
      }
      if (this.active === this.primary) this.onStatus(status);
    };
    this.primary.onFrame = (frame) => this.receive(this.primary, frame);
    this.primary.onAttemptFailed = () => this.tryFallback();
  }

  get status() { return this.active.status; }
  get protocol() { return this.active.protocol; }
  get label() {
    return this.active === this.primary ? this.primary.label : `${this.active.label} (WebSocket retrying)`;
  }

  connect() {
    if (!this.stopped) return;
    this.stopped = false;
    this.primary.connect();
  }

  tryFallback() {
    if (this.stopped || this.fallback || ++this.failures < FAILURES_BEFORE_FALLBACK) return;
    reportTransport('sse-fallback-attempt');
    const fallback = new SseTransport(this.userId);
    this.fallback = fallback;
    fallback.onStatus = (status) => {
      if (this.fallback !== fallback) return;
      // EventSource's open event confirms the server accepted this session.
      if (status === 'online' && this.active !== fallback) {
        this.active = fallback;
        reportTransport('sse-fallback-online');
      }
      if (this.active === fallback) this.onStatus(status);
    };
    fallback.onFrame = (frame) => {
      if (this.fallback === fallback) this.receive(fallback, frame);
    };
    fallback.connect();
  }

  receive(source, frame) {
    if (!this.stopped && (this.active === source || frame.type === 'sessionExpired')) this.onFrame(frame);
    // A WebSocket probe may overlap SSE briefly. Its app frames are ignored
    // until promotion, then any gap is covered by the normal history sync.
  }

  closeFallback() {
    const fallback = this.fallback;
    this.fallback = null;
    fallback?.disconnect();
  }

  reconnectNow() { this.fallback?.reconnectNow(); }
  send(frame) { return this.active.send(frame); }
  sendReceipt(frame) { return this.active.sendReceipt(frame); }
  sendSignal(frame) { return this.active.sendSignal(frame); }

  disconnect() {
    if (this.stopped) return;
    this.stopped = true;
    this.closeFallback();
    this.active = this.primary;
    this.primary.disconnect();
    this.onStatus('offline');
  }
}

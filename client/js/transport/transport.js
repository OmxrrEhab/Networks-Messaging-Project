/**
 * transport.js — the common "shape" of every messaging protocol.
 *
 * Think of a transport as a pipe between this phone and the server.
 * We have three pipes, and they all look the same from the outside:
 *
 *   WebSocketTransport  — one open two-way connection (ws://)
 *   SseTransport        — send with HTTP POST, receive with Server-Sent Events
 *   MockTransport       — fake pipe for testing without a server
 *
 * Every transport has:
 *   connect()              open the pipe (and keep re-opening it if it breaks)
 *   disconnect()           close it for good (e.g. on logout)
 *   send(frame) → Promise  resolves with the server's ack ({type:'ack', messageId, serverTime})
 *   sendReceipt(frame) → Promise  tell the server "delivered" / "read" (no ack needed)
 *   sendSignal(frame)  → Promise  P2P signaling, relayed by the server to frame.to
 *   onFrame(frame)         we set this; called for every frame the server pushes
 *   onStatus(status)       we set this; status is 'connecting' | 'online' | 'offline'
 *   label                  human name shown in the status bar
 *
 * Because they share this shape, the rest of the app (messaging.js)
 * can switch protocol without changing a single line.
 */

import { CONFIG } from '../config.js';
import { WebSocketWithFallback } from './webSocketWithFallback.js';
import { SseTransport } from './sseTransport.js';
import { MockTransport } from './mockTransport.js';

export const PROTOCOLS = {
  ws: 'WebSocket',
  sse: 'HTTP POST + SSE',
};

export function createTransport(protocol, token, userId) {
  if (CONFIG.MODE === 'mock') return new MockTransport(token, protocol);
  if (protocol === 'sse') return new SseTransport(userId);
  return new WebSocketWithFallback(userId);
}

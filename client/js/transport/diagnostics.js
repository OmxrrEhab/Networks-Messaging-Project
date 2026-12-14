import { CONFIG } from '../config.js';

// Call sites pass only transport state, timings and close codes.
export function reportTransport(event, details = {}) {
  if (CONFIG.TRANSPORT_DEBUG) console.info('[chat transport]', { event, ...details });
}

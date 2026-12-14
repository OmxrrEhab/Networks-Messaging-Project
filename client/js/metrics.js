/**
 * metrics.js — numbers for the "Performance Evaluation" part of the report.
 *
 * What we measure on the phone:
 *   1. Round-trip time (RTT): from the first online dispatch until an ack
 *      arrives. Grouped by protocol (WebSocket vs SSE), by encrypted vs
 *      plain, and by private vs group chat.
 *   2. Encryption / decryption time in milliseconds.
 *   3. Startup: page navigation start → chat list ready (to compare the
 *      web app with the native app in mobile/, see docs/web-vs-native.md).
 *
 * We measure on ONE phone (send time and ack time use the same clock),
 * so phones with different clocks do not spoil the numbers.
 * Settings → "Download CSV" exports every sample for Excel/graphs.
 */

const KEY = 'chat_metrics_v2';
const MAX_SAMPLES = 2000;

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || { rtt: [], crypto: [] };
  } catch {
    return { rtt: [], crypto: [] };
  }
}

let data = load();
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
  } catch { /* keep collecting measurements in memory */ }
};

function summary(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
  return { count: values.length, avg, min: sorted[0], max: sorted[sorted.length - 1], p95 };
}

export const metrics = {
  /** One message was acked. */
  recordRtt({ protocol, encrypted, chatType, rttMs }) {
    data.rtt.push({ at: Date.now(), protocol, encrypted, chatType, rttMs: Math.round(rttMs * 10) / 10 });
    if (data.rtt.length > MAX_SAMPLES) data.rtt.shift();
    save();
  },

  recordCrypto(kind, ms) {
    data.crypto.push({ at: Date.now(), kind, ms: Math.round(ms * 1000) / 1000 });
    if (data.crypto.length > MAX_SAMPLES) data.crypto.shift();
    save();
  },

  /** Page start → chat list ready (once per page load). */
  recordStartup(ms) {
    this.recordCrypto('startup', ms);
  },

  /** Rows for the Settings screen: one row per group of samples. */
  table() {
    const rows = [];
    const groups = new Map();
    for (const s of data.rtt) {
      const name = `${s.protocol} · ${s.chatType} · ${s.encrypted ? 'encrypted' : 'plain'}`;
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(s.rttMs);
    }
    for (const [name, values] of [...groups].sort()) rows.push({ name: `RTT ${name}`, ...summary(values) });
    for (const kind of ['encrypt', 'decrypt', 'startup']) {
      const values = data.crypto.filter((c) => c.kind === kind).map((c) => c.ms);
      if (values.length) rows.push({ name: kind === 'startup' ? 'Startup → chat list' : `${kind} time`, ...summary(values) });
    }
    return rows;
  },

  toCsv() {
    const lines = ['type,at,protocol,chatType,encrypted,ms'];
    for (const s of data.rtt) lines.push(`rtt,${s.at},${s.protocol},${s.chatType},${s.encrypted},${s.rttMs}`);
    for (const c of data.crypto) lines.push(`${c.kind},${c.at},,,,${c.ms}`);
    return lines.join('\n');
  },

  reset() {
    data = { rtt: [], crypto: [] };
    save();
  },
};

/**
 * metrics.js — the numbers for "web app vs native app" (see docs/web-vs-native.md).
 *
 * Recorded the SAME way as the web app (client/js/metrics.js) so they can be compared:
 *   rtt      First WebSocket dispatch → server ack (same monotonic clock, ms)
 *   startup  app JS initialization → first saved-session chat list layout (ms)
 * Saved on the phone. The Stats screen shows avg / p95 and can share a CSV.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'native_metrics_v1';
const MAX = 2000;
let data = { rtt: [], startup: [] };
let loaded = false;

export async function loadMetrics() {
  try {
    const saved = JSON.parse(await AsyncStorage.getItem(KEY));
    if (saved) data = { rtt: saved.rtt || [], startup: saved.startup || [] };
  } catch { /* start empty */ }
  loaded = true;
}

const save = () => loaded && AsyncStorage.setItem(KEY, JSON.stringify(data)).catch(() => {});

export function recordRtt({ chatType, encrypted, rttMs }) {
  data.rtt.push({ at: Date.now(), chatType, encrypted, rttMs });
  if (data.rtt.length > MAX) data.rtt.shift();
  save();
}

export function recordStartup(ms) {
  data.startup.push({ at: Date.now(), ms });
  if (data.startup.length > MAX) data.startup.shift();
  save();
}

function summary(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: values.length,
    avg: values.reduce((a, b) => a + b, 0) / values.length,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

export function table() {
  const groups = new Map();
  for (const sample of data.rtt) {
    const key = `${sample.chatType} · ${sample.encrypted ? 'encrypted' : 'plain'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(sample.rttMs);
  }
  const rows = Array.from(groups, ([key, values]) => ({ name: `RTT · ${key}`, ...summary(values) }));
  if (data.startup.length) rows.push({ name: 'Startup → chat list', ...summary(data.startup.map((s) => s.ms)) });
  return rows;
}

/** Same columns as the web app's CSV, so both files can go into one spreadsheet. */
export function toCsv() {
  const lines = ['type,at,protocol,chatType,encrypted,ms'];
  for (const s of data.rtt) lines.push(`rtt,${s.at},native-ws,${s.chatType},${s.encrypted},${s.rttMs}`);
  for (const s of data.startup) lines.push(`startup,${s.at},native,,,${s.ms}`);
  return lines.join('\n');
}

export function resetMetrics() {
  data = { rtt: [], startup: [] };
  save();
}

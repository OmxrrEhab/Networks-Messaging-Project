#!/usr/bin/env node
/**
 * udp-tcp.js — Advanced option: UDP vs TCP performance comparison.
 *
 * Browsers cannot open raw UDP or TCP sockets, so this comparison runs as a
 * small Node.js tool between two computers on the same Wi-Fi (or one
 * computer talking to itself). It sends chat-sized messages both ways and
 * measures what a chat app cares about:
 *
 *   1. Setup time   TCP needs a 3-way handshake before the first byte; UDP doesn't.
 *   2. Latency      ping-pong, one message every N ms → RTT avg / p50 / p95 / max, jitter
 *   3. Burst        N messages as fast as possible → messages/s, loss, out-of-order
 *
 * TCP gives order + no loss (retransmission) at the cost of head-of-line
 * blocking; UDP gives none of that, so the app would have to add it itself.
 *
 * Usage
 *   computer A:  node bench/udp-tcp.js server [--port 5050]
 *   computer B:  node bench/udp-tcp.js client <A's IP> [options]
 *
 * Client options
 *   --port 5050      same port as the server (TCP and UDP both use it)
 *   --count 500      ping-pong messages per protocol
 *   --interval 10    ms between ping-pong messages
 *   --size 256       bytes per message (a typical chat message + JSON ≈ 200–300 B)
 *   --burst 5000     messages in the burst test
 *   --nagle          leave Nagle's algorithm ON for TCP (default: off, like WebSockets)
 *   --csv file.csv   save every RTT sample (for graphs in the report)
 */

const net = require('net');
const dgram = require('dgram');
const fs = require('fs');
const { once } = require('node:events');
const { parseArgs } = require('node:util');

/* ---------------- arguments ---------------- */

const { positionals: [mode, host], values: options } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: 'string', default: '5050' },
    bind: { type: 'string', default: '0.0.0.0' },
    count: { type: 'string', default: '500' },
    interval: { type: 'string', default: '10' },
    size: { type: 'string', default: '256' },
    burst: { type: 'string', default: '5000' },
    nagle: { type: 'boolean' },
    csv: { type: 'string' },
  },
});
function integerOption(name, min, max) {
  const value = Number(options[name]);
  if (!/^\d+$/.test(options[name]) || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`--${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}
const PORT = integerOption('port', 1, 65535);
const COUNT = integerOption('count', 1, 10000);
const INTERVAL = integerOption('interval', 0, 10000);
const SIZE = integerOption('size', 16, 60000);
const BURST = integerOption('burst', 1, 50000);
const NAGLE = options.nagle;
const CSV = options.csv;
const LOSS_TIMEOUT_MS = 1000; // a UDP echo later than this counts as lost

/*
 * Message layout (SIZE bytes): [ test id: 1 byte | seq: uint32 | padding ... ]
 * We keep the send time on the client (a Map), not in the packet, so both
 * computers' clocks never need to agree.
 * Over TCP every message gets a 4-byte length prefix, because TCP is a byte
 * stream with no message boundaries (UDP keeps boundaries by itself).
 */
const TEST = { ping: 1, burst: 2 };

function makeMessage(test, seq) {
  const buf = Buffer.alloc(SIZE, 0x61); // 'a' padding
  buf.writeUInt8(test, 0);
  buf.writeUInt32BE(seq, 1);
  return buf;
}
const readMessage = (buf) => ({ test: buf.readUInt8(0), seq: buf.readUInt32BE(1) });

function frame(buf) {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(buf.length);
  return Buffer.concat([header, buf]);
}

/** Split a TCP byte stream back into messages. */
function deframer(onMessage, onInvalid) {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const len = pending.readUInt32BE(0);
      if (len < 16 || len > 60000) return onInvalid();
      if (pending.length < 4 + len) break;
      onMessage(pending.subarray(4, 4 + len));
      pending = pending.subarray(4 + len);
    }
  };
}

/* ---------------- server: echo everything back ---------------- */

async function runServer() {
  const tcp = net.createServer((socket) => {
    socket.setNoDelay(true);
    socket.on('data', deframer((msg) => {
      if (!socket.write(frame(msg)) && !socket.isPaused()) {
        socket.pause();
        socket.once('drain', () => socket.resume());
      }
    }, () => socket.destroy()));
    socket.on('error', () => {});
  });
  const udp = dgram.createSocket('udp4');
  udp.on('message', (msg, from) => {
    if (msg.length >= 16 && msg.length <= 60000) udp.send(msg, from.port, from.address, () => {});
  });
  const ready = Promise.all([once(tcp, 'listening'), once(udp, 'listening')]);
  tcp.listen(PORT, options.bind);
  udp.bind(PORT, options.bind);
  await ready;

  const ips = Object.values(require('os').networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`Echo server on TCP + UDP ${options.bind}:${PORT}. Client command:`);
  for (const ip of options.bind === '0.0.0.0' ? ips : [options.bind]) {
    console.log(`  node server/bench/udp-tcp.js client ${ip} --port ${PORT}`);
  }
}

/* ---------------- client transports (same interface for both) ---------------- */

async function openTcp() {
  const started = process.hrtime.bigint();
  const socket = net.connect(PORT, host);
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  const setupMs = Number(process.hrtime.bigint() - started) / 1e6;
  socket.setNoDelay(!NAGLE);
  const t = { name: NAGLE ? 'TCP (Nagle on)' : 'TCP', setupMs, onMessage: () => {} };
  socket.on('data', deframer((msg) => t.onMessage(msg), () => socket.destroy()));
  t.send = (buf) => new Promise((resolve, reject) => {
    socket.write(frame(buf), (error) => error ? reject(error) : resolve());
  });
  t.close = () => socket.destroy();
  return t;
}

async function openUdp() {
  const socket = dgram.createSocket('udp4');
  socket.connect(PORT, host); // only filters / sets the default peer: no packets are exchanged
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.on('error', reject);
  });
  const t = { name: 'UDP', setupMs: 0, onMessage: () => {} };
  socket.on('message', (msg) => t.onMessage(msg));
  t.send = (buf) => new Promise((resolve, reject) => {
    socket.send(buf, (error) => error ? reject(error) : resolve());
  });
  t.close = () => socket.close();
  return t;
}

/* ---------------- tests ---------------- */

const now = () => Number(process.hrtime.bigint()) / 1e6; // ms, high resolution
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Ping-pong: one message every INTERVAL ms, measure each RTT. */
async function pingTest(t) {
  const sentAt = new Map();
  const rtts = [];
  t.onMessage = (buf) => {
    if (buf.length !== SIZE) return;
    const { test, seq } = readMessage(buf);
    if (test !== TEST.ping || !sentAt.has(seq)) return;
    const rtt = now() - sentAt.get(seq);
    if (rtt <= LOSS_TIMEOUT_MS) rtts.push({ seq, rtt });
    sentAt.delete(seq); // a duplicate echo is ignored
  };
  for (let seq = 0; seq < COUNT; seq++) {
    sentAt.set(seq, now());
    await t.send(makeMessage(TEST.ping, seq));
    await sleep(INTERVAL);
  }
  await sleep(LOSS_TIMEOUT_MS); // wait for the last echoes; whatever is still missing is lost
  return { rtts, lost: COUNT - rtts.length };
}

/** Burst: send BURST messages back-to-back, measure how long until the echoes stop. */
async function burstTest(t) {
  let received = 0;
  let outOfOrder = 0;
  let lastSeq = -1;
  let lastArrival = 0;
  let lastSend = 0;
  const sentAt = new Map();
  t.onMessage = (buf) => {
    if (buf.length !== SIZE) return;
    const { test, seq } = readMessage(buf);
    if (test !== TEST.burst || !sentAt.has(seq)) return;
    const arrivedAt = now();
    const elapsed = arrivedAt - sentAt.get(seq);
    sentAt.delete(seq);
    if (elapsed > LOSS_TIMEOUT_MS) return;
    received++;
    if (seq < lastSeq) outOfOrder++;
    lastSeq = Math.max(lastSeq, seq);
    lastArrival = arrivedAt;
  };
  const start = now();
  for (let offset = 0; offset < BURST; offset += 256) {
    const batch = [];
    for (let seq = offset; seq < Math.min(offset + 256, BURST); seq++) {
      lastSend = now();
      sentAt.set(seq, lastSend);
      batch.push(t.send(makeMessage(TEST.burst, seq)));
    }
    await Promise.all(batch);
  }
  const deadline = lastSend + LOSS_TIMEOUT_MS;
  while (received < BURST && now() < deadline) await sleep(10);
  const seconds = ((received === BURST ? lastArrival : deadline) - start) / 1000;
  return {
    received,
    lost: BURST - received,
    outOfOrder,
    msgPerSec: received / seconds,
    mbitPerSec: (received * SIZE * 2 * 8) / seconds / 1e6, // both directions
  };
}

/* ---------------- statistics ---------------- */

function summarize(values) {
  if (values.length === 0) return { avg: NaN, p50: NaN, p95: NaN, max: NaN, jitter: NaN };
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q) => sorted[Math.ceil(q * sorted.length) - 1];
  // jitter = mean difference between consecutive RTTs (like RFC 3550, without smoothing)
  let jitter = 0;
  for (let i = 1; i < values.length; i++) jitter += Math.abs(values[i] - values[i - 1]);
  return {
    avg: values.reduce((a, b) => a + b, 0) / values.length,
    p50: pick(0.5),
    p95: pick(0.95),
    max: sorted[sorted.length - 1],
    jitter: values.length > 1 ? jitter / (values.length - 1) : 0,
  };
}

const f = (n, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : '–');

async function runClient() {
  if (!host) {
    console.error('Usage: node bench/udp-tcp.js client <server IP> [--count 500 --interval 10 --size 256 --burst 5000 --csv out.csv]');
    process.exit(1);
  }
  console.log(`Target ${host}:${PORT} · ${SIZE} B messages · ping-pong ${COUNT} × every ${INTERVAL} ms · burst ${BURST}\n`);

  const results = [];
  for (const open of [openTcp, openUdp]) {
    const t = await open();
    try {
      process.stdout.write(`${t.name}: ping-pong… `);
      const ping = await pingTest(t);
      process.stdout.write('burst… ');
      const burst = await burstTest(t);
      console.log('done');
      results.push({ name: t.name, setupMs: t.setupMs, ping, burst, rtt: summarize(ping.rtts.map((r) => r.rtt)) });
    } finally {
      t.close();
    }
  }

  console.log('\n| Measure | ' + results.map((r) => r.name).join(' | ') + ' |');
  console.log('|---|' + results.map(() => '---:').join('|') + '|');
  const row = (label, fn) => console.log(`| ${label} | ${results.map(fn).join(' | ')} |`);
  row('Connection setup (ms)', (r) => f(r.setupMs));
  row('RTT average (ms)', (r) => f(r.rtt.avg));
  row('RTT median p50 (ms)', (r) => f(r.rtt.p50));
  row('RTT p95 (ms)', (r) => f(r.rtt.p95));
  row('RTT max (ms)', (r) => f(r.rtt.max));
  row('Jitter (ms)', (r) => f(r.rtt.jitter));
  row(`Ping-pong lost (of ${COUNT})`, (r) => `${r.ping.lost} (${f((100 * r.ping.lost) / COUNT, 1)}%)`);
  row('Burst throughput (msg/s)', (r) => f(r.burst.msgPerSec, 0));
  row('Burst throughput (Mbit/s, both ways)', (r) => f(r.burst.mbitPerSec));
  row(`Burst lost (of ${BURST})`, (r) => `${r.burst.lost} (${f((100 * r.burst.lost) / BURST, 1)}%)`);
  row('Burst out of order', (r) => r.burst.outOfOrder);

  if (CSV) {
    const lines = ['protocol,seq,rtt_ms'];
    for (const r of results) for (const s of r.ping.rtts) lines.push(`${r.name},${s.seq},${s.rtt.toFixed(3)}`);
    fs.writeFileSync(CSV, lines.join('\n'));
    console.log(`\nSaved ${lines.length - 1} RTT samples to ${CSV}`);
  }
}

const fail = (error) => { console.error(error.message); process.exit(1); };
if (mode === 'server') runServer().catch(fail);
else if (mode === 'client') runClient().catch(fail);
else {
  console.log('Usage:\n  node bench/udp-tcp.js server [--port 5050]\n  node bench/udp-tcp.js client <server IP> [options]   (see top of this file)');
  process.exit(1);
}

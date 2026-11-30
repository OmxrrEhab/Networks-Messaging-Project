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

/* ---------------- arguments ---------------- */

// positional words (server / client / host) and --name value options
const positional = [];
const options = {};
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) positional.push(arg);
  else if (i + 1 < process.argv.length && !process.argv[i + 1].startsWith('--')) options[arg.slice(2)] = process.argv[++i];
  else options[arg.slice(2)] = true;
}
const [mode, host] = positional;
const opt = (name, fallback) => options[name] ?? fallback;
const PORT = Number(opt('port', 5050));
const COUNT = Number(opt('count', 500));
const INTERVAL = Number(opt('interval', 10));
const SIZE = Math.max(16, Math.min(Number(opt('size', 256)), 60000));
const BURST = Number(opt('burst', 5000));
const NAGLE = opt('nagle', false) === true;
const CSV = opt('csv', null);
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
function deframer(onMessage) {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 4) {
      const len = pending.readUInt32BE(0);
      if (pending.length < 4 + len) break;
      onMessage(pending.subarray(4, 4 + len));
      pending = pending.subarray(4 + len);
    }
  };
}

/* ---------------- server: echo everything back ---------------- */

function runServer() {
  const tcp = net.createServer((socket) => {
    socket.setNoDelay(true);
    socket.on('data', deframer((msg) => socket.write(frame(msg))));
    socket.on('error', () => {});
  });
  tcp.listen(PORT, '0.0.0.0');

  const udp = dgram.createSocket('udp4');
  udp.on('message', (msg, from) => udp.send(msg, from.port, from.address));
  udp.bind(PORT, '0.0.0.0');

  const ips = Object.values(require('os').networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`Echo server on TCP + UDP port ${PORT}. On the other computer run:`);
  for (const ip of ips) console.log(`  node bench/udp-tcp.js client ${ip} --port ${PORT}`);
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
  socket.on('data', deframer((msg) => t.onMessage(msg)));
  t.send = (buf) => socket.write(frame(buf));
  t.close = () => socket.destroy();
  return t;
}

async function openUdp() {
  const socket = dgram.createSocket('udp4');
  socket.connect(PORT, host); // only filters / sets the default peer: no packets are exchanged
  await new Promise((resolve) => socket.once('connect', resolve));
  const t = { name: 'UDP', setupMs: 0, onMessage: () => {} };
  socket.on('message', (msg) => t.onMessage(msg));
  t.send = (buf) => new Promise((resolve) => socket.send(buf, () => resolve()));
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
    const { test, seq } = readMessage(buf);
    if (test !== TEST.ping || !sentAt.has(seq)) return;
    rtts.push({ seq, rtt: now() - sentAt.get(seq) });
    sentAt.delete(seq); // a duplicate echo is ignored
  };
  for (let seq = 0; seq < COUNT; seq++) {
    sentAt.set(seq, now());
    t.send(makeMessage(TEST.ping, seq));
    await sleep(INTERVAL);
  }
  await sleep(LOSS_TIMEOUT_MS); // wait for the last echoes; whatever is still missing is lost
  return { rtts, lost: sentAt.size };
}

/** Burst: send BURST messages back-to-back, measure how long until the echoes stop. */
async function burstTest(t) {
  let received = 0;
  let outOfOrder = 0;
  let lastSeq = -1;
  let lastArrival = 0;
  t.onMessage = (buf) => {
    const { test, seq } = readMessage(buf);
    if (test !== TEST.burst) return;
    received++;
    if (seq < lastSeq) outOfOrder++;
    lastSeq = Math.max(lastSeq, seq);
    lastArrival = now();
  };
  const start = now();
  for (let seq = 0; seq < BURST; seq++) {
    const r = t.send(makeMessage(TEST.burst, seq));
    if (seq % 256 === 255) await r; // let the event loop breathe (and UDP drain its buffer)
  }
  // wait until all came back, or nothing arrived for LOSS_TIMEOUT_MS
  while (received < BURST && now() - Math.max(lastArrival, start) < LOSS_TIMEOUT_MS) await sleep(20);
  const seconds = ((received === BURST ? lastArrival : lastArrival || now()) - start) / 1000;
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
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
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
    process.stdout.write(`${t.name}: ping-pong… `);
    const ping = await pingTest(t);
    process.stdout.write('burst… ');
    const burst = await burstTest(t);
    t.close();
    console.log('done');
    results.push({ name: t.name, setupMs: t.setupMs, ping, burst, rtt: summarize(ping.rtts.map((r) => r.rtt)) });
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

if (mode === 'server') runServer();
else if (mode === 'client') runClient().catch((err) => { console.error(err.message); process.exit(1); });
else {
  console.log('Usage:\n  node bench/udp-tcp.js server [--port 5050]\n  node bench/udp-tcp.js client <server IP> [options]   (see top of this file)');
  process.exit(1);
}

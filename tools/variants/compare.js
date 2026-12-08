const { createSocket } = require('node:dgram');
const { once } = require('node:events');
const { createServer, createConnection } = require('node:net');
const { performance } = require('node:perf_hooks');
const { LOOPBACK, readLines, writeLine, listen, connect } = require('./tcp-lines');

const WARMUP_ROUNDS = 10;
const TIMEOUT_MS = 250;

function createProbe(send, onReply) {
  let pending;
  onReply((reply) => {
    if (pending?.payload.equals(reply)) pending.complete(true);
  });
  return (payload) => new Promise((resolve) => {
    const started = performance.now();
    const complete = (delivered) => {
      if (pending?.complete !== complete) return;
      pending = undefined;
      clearTimeout(timeout);
      const elapsedMs = performance.now() - started;
      resolve(delivered && elapsedMs <= TIMEOUT_MS ? elapsedMs : null);
    };
    const timeout = setTimeout(() => complete(false), TIMEOUT_MS);
    pending = { payload, complete };
    send(payload, (error) => {
      if (error) complete(false);
    });
  });
}

function trackSocket(socket, sockets) {
  sockets.add(socket);
  socket.on('error', () => socket.destroy());
  socket.once('close', () => sockets.delete(socket));
  return socket;
}

async function openTcpServer(servers, sockets, handle) {
  const server = createServer({ noDelay: true }, (socket) => handle(trackSocket(socket, sockets)));
  const port = await listen(server);
  servers.push(server);
  return port;
}

async function openTcpProbe(port, sockets) {
  const socket = trackSocket(await connect(LOOPBACK, port), sockets);
  return createProbe((payload, done) => {
    if (socket.destroyed) return done(new Error('TCP connection closed'));
    writeLine(socket, payload, done);
  }, (receive) => readLines(socket, receive));
}

async function openUdpProbe(datagrams) {
  const receiver = createSocket('udp4');
  datagrams.push(receiver);
  const ready = once(receiver, 'listening');
  receiver.bind(0, LOOPBACK);
  await ready;
  receiver.on('error', () => {});
  receiver.on('message', (payload, remote) => receiver.send(payload, remote.port, remote.address, () => {}));

  const sender = createSocket('udp4');
  datagrams.push(sender);
  const connected = once(sender, 'connect');
  sender.connect(receiver.address().port, LOOPBACK);
  await connected;
  sender.on('error', () => {});
  return createProbe((payload, done) => sender.send(payload, done), (receive) => sender.on('message', receive));
}

function samplePayload(index, bytes) {
  return Buffer.from(String(index).padStart(8, '0').padEnd(bytes, 'x'));
}

async function measure(probe, count, payloadBytes) {
  for (let index = 0; index < WARMUP_ROUNDS; index += 1) {
    await probe(samplePayload(index, payloadBytes));
  }

  const latencies = [];
  const start = performance.now();
  for (let index = 0; index < count; index += 1) {
    const rtt = await probe(samplePayload(index + WARMUP_ROUNDS, payloadBytes));
    if (rtt !== null) latencies.push(rtt);
  }

  const elapsedMs = performance.now() - start;
  const delivered = latencies.length;
  return {
    attempted: count,
    delivered,
    deliveryPercent: 100 * delivered / count,
    elapsedMs,
    deliveredRoundTripsPerSecond: 1000 * delivered / elapsedMs,
    meanRttMs: delivered ? latencies.reduce((sum, rtt) => sum + rtt, 0) / delivered : null,
    p95RttMs: delivered ? latencies.sort((a, b) => a - b)[Math.ceil(delivered * 0.95) - 1] : null
  };
}

async function runComparison(kind, count = 200, payloadBytes = 256) {
  if (!['udp-tcp', 'p2p-relay'].includes(kind) ||
      !Number.isInteger(count) || count < 1 || count > 1000 ||
      !Number.isInteger(payloadBytes) || payloadBytes < 8 || payloadBytes > 1200) {
    throw new Error('Usage: node tools/variants/compare.js <udp-tcp|p2p-relay> [count 1-1000] [payload-bytes 8-1200]');
  }

  const servers = [];
  const sockets = new Set();
  const datagrams = [];
  try {
    const target = await openTcpServer(servers, sockets, (socket) => {
      readLines(socket, (payload) => writeLine(socket, payload));
    });
    const direct = await openTcpProbe(target, sockets);
    const environment = { scope: 'IPv4 loopback', host: LOOPBACK, payloadBytes, warmupRounds: WARMUP_ROUNDS, timeoutMs: TIMEOUT_MS, concurrency: 1 };

    if (kind === 'udp-tcp') {
      const udp = await openUdpProbe(datagrams);
      return { comparison: kind, environment, tcp: await measure(direct, count, payloadBytes), udp: await measure(udp, count, payloadBytes) };
    }

    const relayPort = await openTcpServer(servers, sockets, (downstream) => {
      const upstream = trackSocket(createConnection({ host: LOOPBACK, port: target, noDelay: true }), sockets);
      downstream.pipe(upstream);
      upstream.pipe(downstream);
      upstream.once('close', () => downstream.destroy());
      downstream.once('close', () => upstream.destroy());
    });
    const relay = await openTcpProbe(relayPort, sockets);
    return { comparison: kind, environment, direct: await measure(direct, count, payloadBytes), relay: await measure(relay, count, payloadBytes) };
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all([
      ...servers.map((server) => new Promise((resolve) => server.close(resolve))),
      ...datagrams.map((socket) => new Promise((resolve, reject) => {
        try {
          socket.close(resolve);
        } catch (error) {
          if (error.code === 'ERR_SOCKET_DGRAM_NOT_RUNNING') resolve();
          else reject(error);
        }
      }))
    ]);
  }
}

if (require.main === module) {
  const [kind, count = '200', bytes = '256'] = process.argv.slice(2);
  runComparison(kind, Number(count), Number(bytes))
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

module.exports = { runComparison };

'use strict';

const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');
const { parseArgs } = require('node:util');
const nacl = require('../client/vendor/nacl-fast.min.js');
const { DEFAULT_TIMEOUT_MS, openEventStream, openWebSocket, requestJson, startFixture } = require('../test/fixtures');
const { openLiveCase } = require('./live-benchmark');

function integerOption(label, value, minimum, maximum) {
  const number = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(number) || number < minimum || number > maximum) {
    throw new Error(`${label} must be an integer from ${minimum} to ${maximum}`);
  }
  return number;
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

function average(values) {
  return values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
}

function percentile95(values) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return round(ordered[Math.ceil(ordered.length * 0.95) - 1]);
}

function summarizeAttempts(attempts, elapsedMs) {
  const latencies = attempts.flatMap(attempt => attempt.deliveries);
  const acceptances = attempts.flatMap(attempt => attempt.acceptance === null ? [] : [attempt.acceptance]);
  const expectedDeliveries = attempts.reduce((sum, attempt) => sum + attempt.expectedDeliveries, 0);
  return {
    submittedMessages: attempts.length,
    acceptedMessages: acceptances.length,
    sendFailures: attempts.length - acceptances.length,
    expectedRecipientDeliveries: expectedDeliveries,
    deliveredUniqueMessages: latencies.length,
    missedRecipientDeliveries: expectedDeliveries - latencies.length,
    intervalMs: round(elapsedMs),
    meanSenderToRecipientLatencyMs: average(latencies),
    p95SenderToRecipientLatencyMs: percentile95(latencies),
    recipientDeliveriesPerSecond: round(latencies.length / (elapsedMs / 1000)),
    deliverySuccessPercent: round(100 * latencies.length / expectedDeliveries),
    meanServerAcceptanceRoundTripMs: average(acceptances),
    firstErrors: attempts.flatMap(attempt => attempt.errors).slice(0, 3),
  };
}

function createWorkload({ pairCount, recipientsPerSender, useGroup }) {
  const lanes = Array.from({ length: pairCount }, (_, laneIndex) => {
    const sender = `sender-${laneIndex}`;
    const receivers = Array.from({ length: recipientsPerSender }, (_, receiverIndex) => `receiver-${laneIndex}-${receiverIndex}`);
    return { sender, receivers, groupId: `group-${laneIndex}` };
  });
  return {
    lanes,
    users: lanes.flatMap(lane => [lane.sender, ...lane.receivers]),
    groups: useGroup ? Object.fromEntries(lanes.map(lane => [lane.groupId, [lane.sender, ...lane.receivers]])) : {},
  };
}

async function connectClient(fixture, protocol, id) {
  const token = fixture.token(id);
  const connect = protocol === 'ws' ? openWebSocket : openEventStream;
  const start = performance.now();
  const receive = await connect(fixture.baseUrl, { token, live: fixture.live, retain: () => false });
  return {
    receive,
    token,
    readyMs: receive.ready.receivedAt - start,
  };
}

async function submit(fixture, protocol, sender, message, timeoutMs) {
  const payload = fixture.live ? {
    messageId: message.clientMessageId,
    conversationId: fixture.conversation(message.to.id),
    ...message.payload,
    sentAt: Date.now(),
  } : null;
  if (protocol === 'ws') {
    const frame = await sender.receive.request(fixture.live ? 'message' : 'send', payload ? { payload } : message, { timeoutMs });
    if (frame.event !== (fixture.live ? 'ack' : 'accepted')) throw new Error(frame.data.error?.code ?? frame.data.error ?? frame.event);
    return frame.receivedAt;
  }
  const result = await requestJson(fixture.baseUrl, fixture.live ? '/api/send' : '/api/v1/messages', {
    method: 'POST', token: sender.token, body: payload ? { type: 'message', payload } : message, timeoutMs,
  });
  if (result.status !== (fixture.live ? 200 : 201)) {
    throw new Error(`HTTP ${result.status}: ${result.data.error?.code ?? result.data.error ?? 'send failed'}`);
  }
  return performance.now();
}

function timeWithinDeadline(label, startedAt, observedAt, timeoutMs) {
  const elapsedMs = observedAt - startedAt;
  if (elapsedMs > timeoutMs) throw new Error(`${label} exceeded the ${timeoutMs} ms deadline`);
  return elapsedMs;
}

async function attemptMessage({ fixture, protocol, clients, sender, receivers, to, id, text, key, timeoutMs }) {
  const start = performance.now();
  let payload = { text, kind: 'text' };
  if (key) {
    const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
    payload = {
      ...payload,
      text: Buffer.from(nacl.secretbox(Buffer.from(text), nonce, key)).toString('base64'),
      encrypted: true,
      nonce: Buffer.from(nonce).toString('base64'),
    };
  }
  const waits = receivers.map(receiver => clients.get(receiver).receive.next(
    frame => frame.event === 'message' && (fixture.live ? frame.data.messageId : frame.data.message.clientMessageId) === id,
    timeoutMs,
  ).then(frame => {
    if (!key) return timeWithinDeadline('Recipient delivery', start, frame.receivedAt, timeoutMs);
    const { text: ciphertext, nonce } = frame.data;
    const plaintext = nacl.secretbox.open(Buffer.from(ciphertext, 'base64'), Buffer.from(nonce, 'base64'), key);
    if (!plaintext || Buffer.from(plaintext).toString() !== text) throw new Error('Recipient could not verify ciphertext');
    return timeWithinDeadline('Recipient decryption', start, performance.now(), timeoutMs);
  }));
  const send = submit(fixture, protocol, clients.get(sender), {
    clientMessageId: id, to, payload,
  }, timeoutMs).then(observedAt => timeWithinDeadline('Server acceptance', start, observedAt, timeoutMs));
  const [acceptance, ...deliveries] = await Promise.allSettled([send, ...waits]);
  return {
    acceptance: acceptance.status === 'fulfilled' ? acceptance.value : null,
    deliveries: deliveries.filter(result => result.status === 'fulfilled').map(result => result.value),
    expectedDeliveries: receivers.length,
    errors: [acceptance, ...deliveries].filter(result => result.status === 'rejected').map(result => result.reason.message),
  };
}

async function runRounds({ fixture, protocol, clients, workload, useGroup, rounds, text, key, timeoutMs }) {
  const lanes = await Promise.all(workload.lanes.map(async lane => {
    const results = [];
    for (let roundIndex = 0; roundIndex < rounds; roundIndex += 1) {
      const options = { fixture, protocol, clients, sender: lane.sender, text, key, timeoutMs };
      if (useGroup) {
        results.push(await attemptMessage({
          ...options, receivers: lane.receivers, to: { kind: 'group', id: lane.groupId }, id: randomUUID(),
        }));
      } else {
        const deliveries = await Promise.all(lane.receivers.map(receiver => attemptMessage({
          ...options, receivers: [receiver], to: { kind: 'user', id: receiver }, id: randomUUID(),
        })));
        results.push(...deliveries);
      }
    }
    return results;
  }));
  return lanes.flat();
}

async function runCase({ openCase, protocol, name, pairCount, recipientsPerSender, useGroup = false, encrypted = false, payloadBytes, rounds, warmupRounds, timeoutMs }) {
  const workload = createWorkload({ pairCount, recipientsPerSender, useGroup });
  const fixture = await openCase(workload);
  const clients = new Map();
  try {
    const connections = await Promise.allSettled(workload.users.map(async user => {
      clients.set(user, await connectClient(fixture, protocol, user));
    }));
    const failed = connections.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    const key = encrypted ? nacl.randomBytes(nacl.secretbox.keyLength) : null;
    const options = { fixture, protocol, clients, workload, useGroup, text: 'x'.repeat(payloadBytes), key, timeoutMs };
    const warmup = await runRounds({ ...options, rounds: warmupRounds });
    const start = performance.now();
    const measured = await runRounds({ ...options, rounds });
    const elapsedMs = performance.now() - start;
    const warmupFailures = warmup.filter(attempt => attempt.errors.length);
    return {
      name,
      protocol,
      encrypted,
      concurrentSenders: pairCount,
      recipientsPerSender,
      logicalActiveClients: workload.users.length,
      measuredRoundsPerSender: rounds,
      warmupRoundsPerSender: warmupRounds,
      warmupFailedSubmissions: warmupFailures.length,
      meanConnectionReadyMs: average([...clients.values()].map(client => client.readyMs)),
      ...summarizeAttempts(measured, elapsedMs),
    };
  } finally {
    await Promise.allSettled([...clients.values()].map(client => client.receive.close()));
    await fixture.stop();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      messages: { type: 'string', default: '40' },
      pairs: { type: 'string', default: '1,4' },
      bytes: { type: 'string', default: '256' },
      warmup: { type: 'string', default: '5' },
      'group-size': { type: 'string', default: '3' },
      'timeout-ms': { type: 'string', default: String(DEFAULT_TIMEOUT_MS) },
      backend: { type: 'string', default: 'live' },
      encryption: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('Usage: node tools/benchmark.js [--messages 40] [--pairs 1,4] [--bytes 256] [--warmup 5] [--group-size 3] [--timeout-ms 4000] [--backend live|fixture] [--encryption]');
    return;
  }
  if (!['live', 'fixture'].includes(values.backend)) throw new Error('--backend must be live or fixture');
  const pairCounts = values.pairs.split(',').map(value => integerOption('--pairs', value, 1, 32));
  if (values.encryption && (values.backend !== 'live' || !pairCounts.includes(1))) {
    throw new Error('--encryption requires the live backend and a 1-pair plaintext case');
  }

  const groupSize = integerOption('--group-size', values['group-size'], 2, 32);
  const shared = {
    payloadBytes: integerOption('--bytes', values.bytes, 1, 4096),
    rounds: integerOption('--messages', values.messages, 1, 1000),
    warmupRounds: integerOption('--warmup', values.warmup, 0, 100),
    timeoutMs: integerOption('--timeout-ms', values['timeout-ms'], 100, 60000),
  };

  const cases = [];
  const workloads = [
    ...pairCounts.map(pairCount => ({ name: 'private-pairs', pairCount, recipientsPerSender: 1 })),
    { name: 'direct-fanout', pairCount: 1, recipientsPerSender: groupSize },
    { name: 'group-fanout', pairCount: 1, recipientsPerSender: groupSize, useGroup: true },
  ];
  if (values.encryption) workloads.splice(1, 0, { name: 'encrypted-pair', pairCount: 1, recipientsPerSender: 1, encrypted: true });
  const live = values.backend === 'live';
  const openCase = live ? openLiveCase : startFixture;
  for (const [index, workload] of workloads.entries()) {
    const protocols = index % 2 === 0 ? ['ws', 'post-sse'] : ['post-sse', 'ws'];
    for (const protocol of protocols) {
      cases.push(await runCase({ ...shared, ...workload, protocol, openCase }));
    }
  }

  console.log(JSON.stringify({
    observedAtUtc: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    setup: live
      ? 'IPv4 loopback, production server and Node probe clients in one process, fresh file-backed SQLite per case, real registered accounts, no TLS'
      : 'IPv4 loopback, fixture server and Node probe clients in one process, in-memory SQLite, fixture accounts, no TLS',
    methodology: 'Uses one monotonic clock. Latency ends when the recipient parses a unique notification. Throughput includes the complete timed interval. Delivery success counts expected recipient notifications observed before each timeout. Sender receipts and echo events do not count as recipient deliveries. Warmup and setup are excluded from message measurements.',
    ...(values.encryption && { encryptionComparison: 'Uses the same plaintext byte count and the browser TweetNaCl secretbox implementation in Node probes. Measures from before nonce generation and sealing until after the recipient authenticates and decrypts. Both endpoints are preprovisioned with the same key. Key setup and UI are excluded.' }),
    groupComparison: 'Direct sends issue one concurrent submission per recipient. Group sends issue one submission for the same recipients. Both have equal expected recipient deliveries per round.',
    parameters: { ...shared, pairCounts, groupSize },
    cases,
  }, null, 2));

  if (cases.some(result => result.warmupFailedSubmissions || result.sendFailures || result.missedRecipientDeliveries)) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

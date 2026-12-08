const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { performance } = require('node:perf_hooks');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { runComparison } = require('../tools/variants/compare');
const { MAX_LINE_BYTES, readLines } = require('../tools/variants/tcp-lines');

test('TCP framing handles fragmented and coalesced UTF-8 lines', () => {
  const stream = new PassThrough();
  const output = [];
  readLines(stream, (line) => output.push(line.toString('utf8')));
  const messages = Buffer.from('café\nsecond\n');
  stream.write(messages.subarray(0, 4));
  assert.deepEqual(output, []);
  stream.end(messages.subarray(4));
  assert.deepEqual(output, ['café', 'second']);
});

test('TCP framing closes an oversized incomplete message', async () => {
  const stream = new PassThrough();
  readLines(stream, () => assert.fail('Oversized message emitted'));
  const rejected = once(stream, 'error');
  stream.write(Buffer.alloc(MAX_LINE_BYTES + 1, 65));
  const [error] = await rejected;
  assert.match(error.message, /too long/);
});

test('TCP framing accepts a complete UTF-8 message at the byte limit', () => {
  const stream = new PassThrough();
  const output = [];
  readLines(stream, (line) => output.push(line.toString('utf8')));

  const text = 'é'.repeat(MAX_LINE_BYTES / 2);
  const frame = Buffer.from(`${text}\n`);
  stream.write(frame.subarray(0, MAX_LINE_BYTES - 1));
  assert.deepEqual(output, []);
  stream.end(frame.subarray(MAX_LINE_BYTES - 1));
  assert.deepEqual(output, [text]);
});

test('TCP framing closes on empty or invalid UTF-8 messages', async () => {
  for (const invalid of [Buffer.from('\n'), Buffer.from([0xc3, 0x28, 10])]) {
    const stream = new PassThrough();
    readLines(stream, () => assert.fail('Invalid frame or later frame was emitted'));
    const rejected = once(stream, 'error');
    stream.end(Buffer.concat([invalid, Buffer.from('later\n')]));
    const [error] = await rejected;
    assert.match(error.message, /nonempty UTF-8/);
  }
});

test('both transport and topology comparisons deliver real round trips', async () => {
  for (const [comparison, modes] of [['udp-tcp', ['udp', 'tcp']], ['p2p-relay', ['direct', 'relay']]]) {
    const result = await runComparison(comparison, 25, 128);
    assert.equal(result.environment.scope, 'IPv4 loopback');
    assert.equal(result.environment.payloadBytes, 128);
    for (const name of modes) {
      const metrics = result[name];
      assert.equal(metrics.attempted, 25);
      assert.equal(metrics.delivered, 25);
      assert.equal(metrics.deliveryPercent, 100);
      assert.ok(metrics.meanRttMs >= 0);
      assert.ok(metrics.p95RttMs >= 0);
      assert.ok(metrics.deliveredRoundTripsPerSecond > 0);
    }
  }
  await assert.rejects(runComparison('unknown', 25, 128), /Usage/);
  await assert.rejects(runComparison('udp-tcp', 25, 1201), /Usage/);
});

test('comparison excludes replies observed past the deadline before the timeout callback', async (context) => {
  let now = 0;
  context.mock.method(performance, 'now', () => { now += 300; return now; });

  const result = await runComparison('udp-tcp', 1, 8);
  for (const transport of [result.tcp, result.udp]) {
    assert.equal(transport.delivered, 0);
    assert.equal(transport.meanRttMs, null);
    assert.equal(transport.p95RttMs, null);
  }
});

function startPeer(context, args) {
  const peerPath = join(__dirname, '../tools/variants/peer.js');
  const child = spawn(process.execPath, [peerPath, ...args]);
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  context.after(() => {
    if (child.exitCode === null) child.kill();
  });

  function output(pattern) {
    return new Promise((resolve, reject) => {
      function cleanup() {
        child.stdout.removeListener('data', check);
        child.removeListener('close', closed);
      }
      function check() {
        const match = stdout.match(pattern);
        if (match) {
          cleanup();
          resolve(match);
        }
      }
      function closed() {
        cleanup();
        reject(new Error(`Peer exited before expected output. stdout=${stdout} stderr=${stderr}`));
      }
      child.stdout.on('data', check);
      child.once('close', closed);
      check();
    });
  }

  return { child, output };
}

test('two peer processes exchange user messages both ways without a relay', { timeout: 10000 }, async (context) => {
  const listener = startPeer(context, ['listen', '127.0.0.1', '0']);
  const [, port] = await listener.output(/Listening on 127\.0\.0\.1:(\d+)/);
  const connector = startPeer(context, ['connect', '127.0.0.1', port]);
  await Promise.all([
    listener.output(/Direct connection established/),
    connector.output(/Direct connection established/)
  ]);

  connector.child.stdin.write('from connector\n');
  listener.child.stdin.write('from listener\n');
  await Promise.all([
    listener.output(/Peer "from connector"/),
    connector.output(/Peer "from listener"/)
  ]);

  const exited = Promise.all([once(listener.child, 'close'), once(connector.child, 'close')]);
  connector.child.stdin.end();
  listener.child.stdin.end();
  assert.deepEqual(await exited, [[0, null], [0, null]]);
});

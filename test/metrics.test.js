'use strict';

const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { test } = require('node:test');
const { createMetrics } = require('../server/metrics');

test('metrics keep lifetime totals while expiring one-second rate buckets', (t) => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const metrics = createMetrics();
  const connections = { ws: 1, sse: 2, total: 3 };

  metrics.recordSend('ws', false);
  metrics.recordSend('post', true);
  metrics.recordDelivery('ws');
  metrics.recordAcknowledgement();
  assert.deepEqual(metrics.snapshot(connections).last60Seconds, { acceptedPerSecond: 1, deliveredPerSecond: 1 });

  now += 1000;
  metrics.recordSend('post', false);
  metrics.recordDelivery('sse');
  assert.deepEqual(metrics.snapshot(connections).last60Seconds, { acceptedPerSecond: 1, deliveredPerSecond: 1 });

  now += 59_000;
  const aged = metrics.snapshot(connections);
  assert.deepEqual(aged.last60Seconds, { acceptedPerSecond: 1 / 60, deliveredPerSecond: 1 / 60 });
  assert.deepEqual(aged.activeConnections, connections);
  assert.equal(aged.acceptedMessages, 2);
  assert.deepEqual(aged.acceptedByTransport, { ws: 1, post: 1 });
  assert.deepEqual(aged.deliveredEvents, { ws: 1, sse: 1 });
  assert.equal(aged.duplicateSends, 1);
  assert.equal(aged.acknowledgements, 1);

  now += 1000;
  assert.deepEqual(metrics.snapshot(connections).last60Seconds, { acceptedPerSecond: 0, deliveredPerSecond: 0 });
});

'use strict';

const { performance } = require('node:perf_hooks');

function createMetrics() {
  const started = performance.now();
  const eventWindow = [];
  const deliveredEvents = { ws: 0, sse: 0 };
  const acceptedByTransport = { ws: 0, post: 0 };
  let acceptedMessages = 0;
  let duplicateSends = 0;
  let acknowledgements = 0;

  function bucket() {
    const second = Math.floor((performance.now() - started) / 1000);
    const index = second % 60;
    if (eventWindow[index]?.second !== second) {
      eventWindow[index] = { second, accepted: 0, delivered: 0 };
    }
    return eventWindow[index];
  }

  return {
    recordSend(transport, duplicate) {
      if (duplicate) {
        duplicateSends += 1;
        return;
      }
      acceptedMessages += 1;
      acceptedByTransport[transport] += 1;
      bucket().accepted += 1;
    },
    recordAcknowledgement() {
      acknowledgements += 1;
    },
    recordDelivery(transport) {
      deliveredEvents[transport] += 1;
      bucket().delivered += 1;
    },
    snapshot(activeConnections) {
      const uptimeSeconds = (performance.now() - started) / 1000;
      const second = Math.floor(uptimeSeconds);
      let accepted = 0;
      let delivered = 0;
      for (const item of eventWindow) {
        if (item && second - item.second < 60) {
          accepted += item.accepted;
          delivered += item.delivered;
        }
      }
      const seconds = Math.max(1, Math.min(60, second + 1));
      return {
        uptimeSeconds,
        activeConnections,
        acceptedMessages,
        acceptedByTransport: { ...acceptedByTransport },
        duplicateSends,
        acknowledgements,
        deliveredEvents: { ...deliveredEvents },
        last60Seconds: { acceptedPerSecond: accepted / seconds, deliveredPerSecond: delivered / seconds },
      };
    },
  };
}

module.exports = { createMetrics };

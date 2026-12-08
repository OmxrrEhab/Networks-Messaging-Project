'use strict';

const { randomUUID } = require('node:crypto');

function createConnections({ mailbox, metrics, reauthenticate }) {
  const active = new Set();
  const users = new Map();

  function remove(connection) {
    if (!active.delete(connection)) return;
    const userConnections = users.get(connection.userId);
    userConnections.delete(connection);
    if (userConnections.size === 0) users.delete(connection.userId);
  }

  function close(connection) {
    remove(connection);
    connection.transport.close();
  }

  async function refreshSession(connection) {
    const session = await reauthenticate(connection.token);
    if (!active.has(connection)) return false;
    if (session.userId !== connection.userId) {
      close(connection);
      return false;
    }
    connection.expiresAt = session.expiresAt;
    return true;
  }

  async function pump(connection) {
    while (connection.pending && active.has(connection)) {
      connection.pending = false;
      if (!await refreshSession(connection)) return;
      const page = mailbox.list(connection.userId, { after: connection.after, limit: 50 });
      for (const entry of page.entries) {
        if (!active.has(connection)) return;
        if (connection.expiresAt <= Date.now()) {
          close(connection);
          return;
        }
        await connection.transport.deliver(entry);
        connection.after = entry.sequence;
        metrics.recordDelivery(connection.transport.kind);
      }
      if (page.hasMore) connection.pending = true;
    }
  }

  function wake(connection) {
    if (!connection.ready || !active.has(connection)) return;
    connection.pending = true;
    if (connection.pumping) return;
    connection.pumping = true;
    void pump(connection).catch(() => close(connection)).finally(() => {
      connection.pumping = false;
      if (connection.pending) wake(connection);
    });
  }

  async function open(transport, session, token, after) {
    const connection = {
      transport, token, userId: session.userId, expiresAt: session.expiresAt, after,
      ready: false, pending: false, pumping: false, checking: false,
    };
    active.add(connection);
    if (!users.has(session.userId)) users.set(session.userId, new Set());
    users.get(session.userId).add(connection);
    transport.onClose(() => remove(connection));
    try {
      await transport.ready({ sessionId: randomUUID(), userId: session.userId });
      connection.ready = true;
      wake(connection);
    } catch {
      close(connection);
    }
  }

  function notify(userIds) {
    for (const userId of userIds) {
      for (const connection of users.get(userId) || []) wake(connection);
    }
  }

  function heartbeat() {
    for (const connection of active) {
      if (connection.expiresAt <= Date.now() || !connection.transport.alive()) {
        close(connection);
      } else if (!connection.checking) {
        connection.checking = true;
        void refreshSession(connection).catch(() => close(connection)).finally(() => {
          connection.checking = false;
        });
      }
    }
  }

  function counts() {
    const result = { ws: 0, sse: 0, total: active.size };
    for (const connection of active) result[connection.transport.kind] += 1;
    return result;
  }

  function closeAll() {
    for (const connection of active) close(connection);
  }

  return { open, notify, heartbeat, counts, closeAll };
}

module.exports = { createConnections };

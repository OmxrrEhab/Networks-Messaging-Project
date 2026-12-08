'use strict';

const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function readEntry(row) {
  return {
    sequence: row.sequence,
    message: {
      id: row.id,
      clientMessageId: row.client_message_id,
      senderId: row.sender_id,
      to: JSON.parse(row.destination),
      payload: JSON.parse(row.payload),
      acceptedAt: row.accepted_at,
    },
    acknowledgedAt: row.acknowledged_at,
  };
}

function createMailbox(filename) {
  const database = new DatabaseSync(filename);
  try {
    return initializeMailbox(database);
  } catch (error) {
    database.close();
    throw error;
  }
}

function initializeMailbox(database) {
  database.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS messages (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      client_message_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      destination TEXT NOT NULL,
      payload TEXT NOT NULL,
      accepted_at TEXT NOT NULL,
      UNIQUE (sender_id, client_message_id)
    );
    CREATE TABLE IF NOT EXISTS mailbox (
      user_id TEXT NOT NULL,
      sequence INTEGER NOT NULL REFERENCES messages(sequence),
      acknowledged_at TEXT,
      PRIMARY KEY (user_id, sequence)
    ) WITHOUT ROWID;
  `);

  const byClientId = database.prepare(`
    SELECT m.*, b.acknowledged_at FROM messages m
    JOIN mailbox b ON b.sequence = m.sequence AND b.user_id = m.sender_id
    WHERE m.sender_id = ? AND m.client_message_id = ?
  `);
  const insertMessage = database.prepare(`
    INSERT INTO messages (id, client_message_id, sender_id, destination, payload, accepted_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertMailbox = database.prepare('INSERT INTO mailbox (user_id, sequence) VALUES (?, ?)');
  const listMessages = database.prepare(`
    SELECT m.*, b.acknowledged_at FROM mailbox b
    JOIN messages m ON m.sequence = b.sequence
    WHERE b.user_id = ? AND b.sequence > ?
    ORDER BY b.sequence LIMIT ?
  `);
  const acknowledge = database.prepare(`
    UPDATE mailbox
    SET acknowledged_at = coalesce(acknowledged_at, ?)
    WHERE user_id = ? AND sequence = (SELECT sequence FROM messages WHERE id = ?)
    RETURNING acknowledged_at
  `);

  return {
    findByClientId(senderId, clientMessageId) {
      const row = byClientId.get(senderId, clientMessageId);
      return row ? { entry: readEntry(row) } : null;
    },
    accept({ senderId, clientMessageId, to, payload, recipientIds }) {
      const destination = JSON.stringify(to);
      const body = JSON.stringify(payload);
      database.exec('BEGIN IMMEDIATE');
      try {
        const previous = byClientId.get(senderId, clientMessageId);
        if (previous && (previous.destination !== destination || previous.payload !== body)) {
          const error = new Error('Client message identifier already used with different content');
          error.code = 'id_conflict';
          throw error;
        }
        let entry;
        if (previous) {
          entry = readEntry(previous);
        } else {
          const id = randomUUID();
          const acceptedAt = new Date().toISOString();
          const { lastInsertRowid: sequence } = insertMessage.run(
            id, clientMessageId, senderId, destination, body, acceptedAt,
          );
          for (const userId of new Set([senderId, ...recipientIds])) {
            insertMailbox.run(userId, sequence);
          }
          entry = {
            sequence,
            message: { id, clientMessageId, senderId, to, payload, acceptedAt },
            acknowledgedAt: null,
          };
        }
        database.exec('COMMIT');
        return { entry, duplicate: Boolean(previous) };
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    list(userId, { after, limit }) {
      const rows = listMessages.all(userId, after, limit + 1);
      const hasMore = rows.length > limit;
      const entries = rows.slice(0, limit).map(readEntry);
      return { entries, nextAfter: entries.at(-1)?.sequence ?? after, hasMore };
    },
    ack(userId, messageId) {
      const result = acknowledge.get(new Date().toISOString(), userId, messageId);
      return result ? { messageId, acknowledgedAt: result.acknowledged_at } : null;
    },
    close() {
      database.close();
    },
  };
}

module.exports = { createMailbox };

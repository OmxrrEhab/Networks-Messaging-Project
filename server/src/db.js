/**
 * db.js — persistent storage (SQLite, built into Node ≥ 22.13: no install needed).
 *
 * Everything the server knows lives in ONE file (data/chat.db), so it
 * survives restarts, and any device that logs in gets the full history.
 *
 * Tables
 *   users          id, username, display_name, password_hash, salt, created_at, last_seen
 *   sessions       token digest → user_id     (expire after 30 days)
 *   conversations  id, type ('private'|'group'), name, created_at
 *   members        conversation_id, user_id
 *   messages       message_id (PK = no duplicates), conversation_id, sender…, text,
 *                  encrypted, nonce, sent_at, server_time, receipt_time,
 *                  kind ('text' | 'voice'), mime, duration_ms
 *                  (a voice message keeps its audio as base64 in `text`, encrypted or not)
 *   receipts       message_id, user_id, delivered_at, read_at   (WhatsApp ticks)
 *   pins           user_id, conversation_id, pinned_at          (chats pinned to the top, per user)
 *
 * The rest of the server only calls the functions exported at the bottom.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const scrypt = require('node:util').promisify(crypto.scrypt);

function openDatabase(DB_FILE = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'chat.db')) {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

  const db = new DatabaseSync(DB_FILE);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS users (
        id            TEXT PRIMARY KEY,
        username      TEXT NOT NULL UNIQUE,
        display_name  TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        salt          TEXT NOT NULL,
        created_at    INTEGER NOT NULL,
        last_seen     INTEGER
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token      TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversations (
        id         TEXT PRIMARY KEY,
        type       TEXT NOT NULL CHECK (type IN ('private', 'group')),
        name       TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS members (
        conversation_id TEXT NOT NULL REFERENCES conversations(id),
        user_id         TEXT NOT NULL REFERENCES users(id),
        PRIMARY KEY (conversation_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS members_by_user ON members (user_id, conversation_id);
      CREATE TABLE IF NOT EXISTS messages (
        message_id      TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id),
        sender_id       TEXT NOT NULL REFERENCES users(id),
        sender_name     TEXT NOT NULL,
        text            TEXT NOT NULL,
        encrypted       INTEGER NOT NULL DEFAULT 0,
        nonce           TEXT,
        sent_at         INTEGER NOT NULL,
        server_time     INTEGER NOT NULL UNIQUE,
        receipt_time    INTEGER
      );
      CREATE INDEX IF NOT EXISTS messages_by_conv    ON messages (conversation_id, server_time);
      CREATE INDEX IF NOT EXISTS messages_by_receipt ON messages (receipt_time);
      CREATE TABLE IF NOT EXISTS message_clock (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        last_time INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO message_clock (id, last_time)
      SELECT 1, MAX(COALESCE(MAX(server_time), 0), COALESCE(MAX(receipt_time), 0)) FROM messages;
      CREATE TABLE IF NOT EXISTS receipts (
        message_id   TEXT NOT NULL REFERENCES messages(message_id),
        user_id      TEXT NOT NULL REFERENCES users(id),
        delivered_at INTEGER,
        read_at      INTEGER,
        PRIMARY KEY (message_id, user_id)
      );
      CREATE TABLE IF NOT EXISTS pins (
        user_id         TEXT NOT NULL REFERENCES users(id),
        conversation_id TEXT NOT NULL REFERENCES conversations(id),
        pinned_at       INTEGER NOT NULL,
        PRIMARY KEY (user_id, conversation_id)
      );
    `);

    const MAX_PINS = 3; // like WhatsApp

    // A login token works for 30 days, then the user has to log in again.
    // (A stolen token stops working on its own; POST /api/logout ends it at once.)
    const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
    const sessionCutoff = () => Date.now() - SESSION_LIFETIME_MS; // sessions created before this are expired

    // Expired sessions are useless: remove them at start-up so the table doesn't grow forever.
    db.prepare('DELETE FROM sessions WHERE created_at <= ?').run(sessionCutoff());

    const MIN_PASSWORD = 6;
    const MAX_PASSWORD = 256;
    const TOKEN = /^[0-9a-f]{48}$/;
    const tokenDigest = (token) => `sha256:${crypto.createHash('sha256').update(token).digest('hex')}`;

    // Preserve sessions created by earlier releases while removing reusable tokens from SQLite.
    transaction(() => {
      const update = db.prepare('UPDATE sessions SET token = ? WHERE token = ?');
      for (const { token } of db.prepare('SELECT token FROM sessions').all()) {
        if (TOKEN.test(token)) update.run(tokenDigest(token), token);
      }
    });

    // Voice messages (added later): an older chat.db gets the new columns here.
    // Existing messages become kind 'text'.
    const messageColumns = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
    if (!messageColumns.includes('kind')) db.exec("ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'");
    if (!messageColumns.includes('mime')) db.exec('ALTER TABLE messages ADD COLUMN mime TEXT');
    if (!messageColumns.includes('duration_ms')) db.exec('ALTER TABLE messages ADD COLUMN duration_ms INTEGER');

    const MAX_TEXT = 20000;               // characters in a text message
    const MAX_VOICE = 1500 * 1024;        // base64 characters in a voice message (≈ 2 min, maybe encrypted)
    const MAX_VOICE_MS = 2 * 60 * 1000;

    /* ---------------- helpers ---------------- */

    /** One clock for messages AND receipts, strictly increasing — even across restarts. */
    const advanceClock = db.prepare('UPDATE message_clock SET last_time = MAX(last_time + 1, ?) WHERE id = 1 RETURNING last_time');
    function nextServerTime() {
      return advanceClock.get(Date.now()).last_time;
    }

    const newId = (prefix) => `${prefix}_${crypto.randomBytes(8).toString('hex')}`;

    /** Run fn inside one transaction (all or nothing). */
    function transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }

    /** An error the client caused (→ 4xx, not retried). */
    class ClientError extends Error {
      constructor(status, message) {
        super(message);
        this.status = status;
      }
    }

    function validateId(value, label) {
      if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(value)) {
        throw new ClientError(400, `Invalid ${label}`);
      }
    }

    /* ---------------- users & sessions ---------------- */

    const toUser = (row) => row && { id: row.id, username: row.username, displayName: row.display_name, lastSeen: row.last_seen ?? null };

    async function register({ username, password, displayName }) {
      username = typeof username === 'string' ? username.trim().toLowerCase() : '';
      if (!/^[a-z0-9_.]{3,20}$/.test(username)) throw new ClientError(400, 'Username: 3–20 letters, numbers, _ or .');
      if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
        throw new ClientError(400, `Password: at least ${MIN_PASSWORD} characters and at most ${MAX_PASSWORD}`);
      }
      if (displayName !== undefined && typeof displayName !== 'string') throw new ClientError(400, 'Invalid display name');

      const salt = crypto.randomBytes(16).toString('hex');
      const user = {
        id: newId('u'),
        username,
        display_name: displayName?.trim().slice(0, 40) || username,
      };
      const passwordHash = (await scrypt(password, salt, 64)).toString('hex');
      return transaction(() => {
        if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw new ClientError(409, 'Username already taken');
        db.prepare('INSERT INTO users (id, username, display_name, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(user.id, user.username, user.display_name, passwordHash, salt, Date.now());
        return { user: toUser(user), token: createSession(user.id) };
      });
    }

    async function login({ username, password }) {
      if (typeof username !== 'string' || typeof password !== 'string' || password.length > MAX_PASSWORD) {
        throw new ClientError(401, 'Wrong username or password');
      }
      const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username.trim().toLowerCase());
      const derived = await scrypt(password, row?.salt ?? '00000000000000000000000000000000', 64);
      const stored = row ? Buffer.from(row.password_hash, 'hex') : Buffer.alloc(64);
      if (!crypto.timingSafeEqual(stored, derived) || !row) throw new ClientError(401, 'Wrong username or password');
      return { user: toUser(row), token: createSession(row.id) };
    }

    function createSession(userId) {
      const token = crypto.randomBytes(24).toString('hex');
      db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(tokenDigest(token), userId, Date.now());
      return token;
    }

    /** Look up the session and the time after which its streams must stop. */
    const findSession = db.prepare(`
      SELECT u.*, s.created_at AS session_created_at FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ? AND s.created_at > ?`);
    function sessionFromToken(token) {
      if (typeof token !== 'string' || !TOKEN.test(token)) return null;
      const row = findSession.get(tokenDigest(token), sessionCutoff());
      return row ? { user: toUser(row), expiresAt: row.session_created_at + SESSION_LIFETIME_MS } : null;
    }
    const userFromToken = (token) => sessionFromToken(token)?.user ?? null;

    function logout(token) {
      if (typeof token === 'string' && TOKEN.test(token)) {
        db.prepare('DELETE FROM sessions WHERE token = ?').run(tokenDigest(token));
      }
    }

    function listUsers() {
      return db.prepare('SELECT * FROM users ORDER BY display_name').all().map(toUser);
    }

    function getUser(id) {
      return toUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
    }

    function setLastSeen(userId, time) {
      db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(time, userId);
    }

    /* ---------------- conversations ---------------- */

    function membersOf(conversationId) {
      return db.prepare('SELECT user_id FROM members WHERE conversation_id = ?').all(conversationId).map((r) => r.user_id);
    }

    const toConversation = (row) => row && {
      id: row.id,
      type: row.type,
      name: row.name,
      members: membersOf(row.id),
      createdAt: row.created_at,
    };

    function getConversation(id) {
      return toConversation(db.prepare('SELECT * FROM conversations WHERE id = ?').get(id));
    }

    /** My chats. `pinnedAt` is MY pin (each user pins their own chats), or null. */
    function conversationsOf(userId) {
      return db.prepare(`
        SELECT c.*, p.pinned_at FROM conversations c
        JOIN members m ON m.conversation_id = c.id AND m.user_id = ?
        LEFT JOIN pins p ON p.conversation_id = c.id AND p.user_id = m.user_id
        ORDER BY c.created_at`).all(userId).map((row) => ({ ...toConversation(row), pinnedAt: row.pinned_at ?? null }));
    }

    /** Pin / unpin a chat for this user. Returns the new pinnedAt (or null). */
    function setPinned(userId, conversationId, pinned) {
      if (!isMember(conversationId, userId)) throw new ClientError(403, 'Not a member of this chat');
      if (!pinned) {
        db.prepare('DELETE FROM pins WHERE user_id = ? AND conversation_id = ?').run(userId, conversationId);
        return null;
      }
      const existing = db.prepare('SELECT pinned_at FROM pins WHERE user_id = ? AND conversation_id = ?').get(userId, conversationId);
      if (existing) return existing.pinned_at;
      const count = db.prepare('SELECT COUNT(*) AS n FROM pins WHERE user_id = ?').get(userId).n;
      if (count >= MAX_PINS) throw new ClientError(409, `You can only pin ${MAX_PINS} chats`);
      const pinnedAt = Date.now();
      db.prepare('INSERT INTO pins (user_id, conversation_id, pinned_at) VALUES (?, ?, ?)').run(userId, conversationId, pinnedAt);
      return pinnedAt;
    }

    function isMember(conversationId, userId) {
      return !!db.prepare('SELECT 1 FROM members WHERE conversation_id = ? AND user_id = ?').get(conversationId, userId);
    }

    /** Returns { conversation, created }. A private chat between two people exists only once. */
    function getOrCreatePrivate(userId, otherId) {
      validateId(otherId, 'userId');
      if (otherId === userId) throw new ClientError(400, 'Pick someone else');
      if (!getUser(otherId)) throw new ClientError(404, 'User not found');
      return transaction(() => {
        const existing = db.prepare(`
          SELECT c.id FROM conversations c
          JOIN members a ON a.conversation_id = c.id AND a.user_id = ?
          JOIN members b ON b.conversation_id = c.id AND b.user_id = ?
          WHERE c.type = 'private'`).get(userId, otherId);
        if (existing) return { conversation: getConversation(existing.id), created: false };
        return { conversation: createConversation('private', null, [userId, otherId]), created: true };
      });
    }

    function createGroup(userId, name, memberIds = []) {
      name = typeof name === 'string' ? name.trim().slice(0, 50) : '';
      if (!name) throw new ClientError(400, 'Group name is required');
      if (!Array.isArray(memberIds) || memberIds.length > 128) throw new ClientError(400, 'Choose up to 128 group members');
      const members = [...new Set([userId, ...memberIds])];
      if (members.length < 3) throw new ClientError(400, 'Pick at least 2 other people for a group');
      for (const id of members) {
        validateId(id, 'group member');
        if (!getUser(id)) throw new ClientError(400, 'Unknown group member');
      }
      return transaction(() => createConversation('group', name, members));
    }

    function createConversation(type, name, memberIds) {
      const id = newId(type === 'group' ? 'g' : 'c');
      db.prepare('INSERT INTO conversations (id, type, name, created_at) VALUES (?, ?, ?, ?)').run(id, type, name, Date.now());
      const add = db.prepare('INSERT INTO members (conversation_id, user_id) VALUES (?, ?)');
      for (const uid of memberIds) add.run(id, uid);
      return getConversation(id);
    }

    /** Everyone who shares at least one chat with userId (they may see each other's presence). */
    function contactsOf(userId) {
      return db.prepare(`
        SELECT DISTINCT m2.user_id FROM members m1
        JOIN members m2 ON m2.conversation_id = m1.conversation_id
        WHERE m1.user_id = ?`).all(userId).map((r) => r.user_id);
    }

    /* ---------------- messages ---------------- */

    /** Fetch receipts in batches so full history can exceed SQLite's parameter limit. */
    function withReceipts(rows) {
      if (rows.length === 0) return [];
      const ids = rows.map((r) => r.message_id);
      const byMessage = new Map();
      for (let offset = 0; offset < ids.length; offset += 1000) {
        const batch = ids.slice(offset, offset + 1000);
        const receipts = db.prepare(
          `SELECT * FROM receipts WHERE message_id IN (${batch.map(() => '?').join(',')})`
        ).all(...batch);
        for (const r of receipts) {
          if (!byMessage.has(r.message_id)) byMessage.set(r.message_id, []);
          byMessage.get(r.message_id).push(r);
        }
      }
      return rows.map((row) => {
        const rs = byMessage.get(row.message_id) || [];
        return {
          messageId: row.message_id,
          conversationId: row.conversation_id,
          senderId: row.sender_id,
          senderName: row.sender_name,
          text: row.text,
          encrypted: !!row.encrypted,
          nonce: row.nonce,
          sentAt: row.sent_at,
          serverTime: row.server_time,
          kind: row.kind || 'text',
          ...(row.kind === 'voice' && { mime: row.mime, durationMs: row.duration_ms }),
          receiptTime: row.receipt_time ?? null,
          deliveredTo: rs.filter((r) => r.delivered_at).map((r) => r.user_id),
          readBy: rs.filter((r) => r.read_at).map((r) => r.user_id),
        };
      });
    }

    function getMessage(messageId) {
      return withReceipts(db.prepare('SELECT * FROM messages WHERE message_id = ?').all(messageId))[0] || null;
    }

    function base64Size(value) {
      if (typeof value !== 'string' || !value || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return 0;
      return Buffer.byteLength(value, 'base64');
    }

    /**
     * Store a message ONCE. A resend (same messageId) is not stored again:
     * we return the stored copy with `duplicate: true` (the client still gets its ack).
     */
    function storeMessage(user, payload) {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new ClientError(400, 'Bad message');
      const { messageId, conversationId, text, encrypted, nonce, sentAt } = payload;
      const kind = payload.kind === undefined ? 'text' : payload.kind;
      if (kind !== 'voice' && kind !== 'text') throw new ClientError(400, 'Invalid message kind');
      if (encrypted !== undefined && typeof encrypted !== 'boolean') throw new ClientError(400, 'Invalid encryption flag');
      validateId(messageId, 'messageId');
      validateId(conversationId, 'conversationId');
      if (!isMember(conversationId, user.id)) throw new ClientError(403, 'Not a member of this chat');
      // UTF-8 and base64 expansion mean that ciphertext may be longer than its text input.
      const maxLength = kind === 'voice' ? MAX_VOICE : encrypted ? 4 * Math.ceil((MAX_TEXT * 3 + 16) / 3) : MAX_TEXT;
      if (typeof text !== 'string' || !text.trim() || text.length > maxLength) {
        throw new ClientError(413, kind === 'voice' ? 'Voice message is too long' : 'Message is empty or too long');
      }
      if (encrypted && (base64Size(nonce) !== 24 || base64Size(text) <= 16)) throw new ClientError(400, 'Invalid encrypted message');
      if (sentAt !== undefined && (!Number.isSafeInteger(sentAt) || sentAt < 0)) throw new ClientError(400, 'Invalid sentAt');
      let mime = null;
      let durationMs = null;
      if (kind === 'voice') {
        mime = payload.mime;
        durationMs = payload.durationMs;
        if (typeof mime !== 'string' || mime.length > 100 || !/^audio\/[\w.+-]+(;[\w=.,\s-]*)?$/.test(mime)) {
          throw new ClientError(400, 'Bad audio type');
        }
        if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > MAX_VOICE_MS) {
          throw new ClientError(400, 'Bad voice message length');
        }
        if (!encrypted && !base64Size(text)) throw new ClientError(400, 'Invalid audio data');
      }

      return transaction(() => {
        const existing = getMessage(messageId);
        if (existing) {
          if (existing.senderId !== user.id || existing.conversationId !== conversationId || existing.text !== text ||
              existing.encrypted !== !!encrypted || existing.nonce !== (encrypted ? nonce : null) || existing.kind !== kind ||
              (kind === 'voice' && (existing.mime !== mime || existing.durationMs !== durationMs))) {
            throw new ClientError(409, 'messageId already used for another message');
          }
          return { message: existing, duplicate: true };
        }
        db.prepare(`
          INSERT INTO messages (message_id, conversation_id, sender_id, sender_name, text, encrypted, nonce, sent_at, server_time, kind, mime, duration_ms)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          messageId, conversationId, user.id, user.displayName, text,
          encrypted ? 1 : 0, encrypted ? nonce : null,
          sentAt ?? Date.now(), nextServerTime(), kind, mime, durationMs
        );
        return { message: getMessage(messageId), duplicate: false };
      });
    }

    function messagesOf(conversationId) {
      return withReceipts(db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY server_time').all(conversationId));
    }

    /** New messages AND old ones whose ticks changed after `since`, in all my chats. */
    function missedSince(userId, since) {
      return withReceipts(db.prepare(`
        SELECT m.* FROM messages m
        JOIN members mb ON mb.conversation_id = m.conversation_id AND mb.user_id = ?
        WHERE m.server_time > ? OR IFNULL(m.receipt_time, 0) > ?
        ORDER BY m.server_time`).all(userId, since, since));
    }

    /**
     * "userId got (delivered) / saw (read) these messages".
     * Returns confirmed IDs (including retries), changed IDs, and the update time.
     */
    function storeReceipt(userId, conversationId, messageIds, status) {
      if (status !== 'delivered' && status !== 'read') throw new ClientError(400, 'Bad receipt status');
      validateId(conversationId, 'conversationId');
      if (!isMember(conversationId, userId)) throw new ClientError(403, 'Not a member of this chat');
      if (!Array.isArray(messageIds) || messageIds.length > 1000) throw new ClientError(400, 'Send up to 1000 messageIds');
      for (const id of messageIds) validateId(id, 'messageId');

      return transaction(() => {
        const now = Date.now();
        const changed = [];
        const confirmed = [];
        let time = null;
        const findMessage = db.prepare('SELECT sender_id, conversation_id FROM messages WHERE message_id = ?');
        const findReceipt = db.prepare('SELECT * FROM receipts WHERE message_id = ? AND user_id = ?');
        const updateReceipt = db.prepare(`
          INSERT INTO receipts (message_id, user_id, delivered_at, read_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (message_id, user_id) DO UPDATE SET delivered_at = excluded.delivered_at, read_at = excluded.read_at`);
        const updateTime = db.prepare('UPDATE messages SET receipt_time = ? WHERE message_id = ?');
        for (const id of new Set(messageIds)) {
          const msg = findMessage.get(id);
          if (!msg || msg.conversation_id !== conversationId || msg.sender_id === userId) continue;
          confirmed.push(id);
          const before = findReceipt.get(id, userId);
          const delivered = before?.delivered_at || now; // read implies delivered
          const read = status === 'read' ? before?.read_at || now : before?.read_at || null;
          if (before && before.delivered_at && (before.read_at || !read)) continue; // nothing new
          updateReceipt.run(id, userId, delivered, read);
          time ??= nextServerTime();
          updateTime.run(time, id);
          changed.push(id);
        }
        return { changed, confirmed, time };
      });
    }

    /* ---------------- statistics ---------------- */

    /** What is stored right now, for GET /api/stats (the server's monitoring numbers). */
    function storageStats() {
      const count = (sql, ...params) => db.prepare(sql).get(...params).n;
      return {
        users: count('SELECT COUNT(*) AS n FROM users'),
        privateChats: count("SELECT COUNT(*) AS n FROM conversations WHERE type = 'private'"),
        groups: count("SELECT COUNT(*) AS n FROM conversations WHERE type = 'group'"),
        storedMessages: count('SELECT COUNT(*) AS n FROM messages'),
        voiceMessages: count("SELECT COUNT(*) AS n FROM messages WHERE kind = 'voice'"),
        encryptedMessages: count('SELECT COUNT(*) AS n FROM messages WHERE encrypted = 1'),
        activeSessions: count('SELECT COUNT(*) AS n FROM sessions WHERE created_at > ?', sessionCutoff()),
        databaseBytes: fs.existsSync(DB_FILE) ? fs.statSync(DB_FILE).size : 0,
      };
    }

    return {
      ClientError,
      SESSION_LIFETIME_MS, validateId,
      storageStats,
      register, login, logout, sessionFromToken, userFromToken, listUsers, getUser, setLastSeen,
      getConversation, conversationsOf, setPinned, isMember, getOrCreatePrivate, createGroup, contactsOf,
      storeMessage, messagesOf, missedSince, storeReceipt,
      DB_FILE,
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { openDatabase };

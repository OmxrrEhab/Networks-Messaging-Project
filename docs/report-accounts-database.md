# Report section: accounts, database and group chat (Person C)

Bullet points for the 3-page design PDF. Code: `server/src/db.js`. Tests: `server/test/db.test.js`, `server/test/accounts.test.js`.

## Additional feature 1: user registration and persistent database storage

- **Storage engine:** SQLite through Node's built-in `node:sqlite` (Node 22.13+). One file, `server/data/chat.db`; no database server and nothing native to compile on the demo laptop.
- **Tables:** `users`, `sessions`, `conversations`, `members`, `messages`, `receipts`, `pins`. Foreign keys are on, so a message can't point to a chat or user that doesn't exist.
- **Registration:** username 3–20 characters (`a-z 0-9 _ .`), stored lower-case so `Ahmed` and `ahmed` are one account. Password at least 6 characters.
- **Passwords:** never stored. We keep `scrypt(password, salt)` with a random 16-byte salt per user, so equal passwords give different hashes. Login compares hashes with `timingSafeEqual`, and gives the same error for "no such user" and "wrong password".
- **Sessions:** login returns a random 192-bit token saved in `sessions`. Sent as `Authorization: Bearer` on HTTP, and as `?token=` for WebSocket and SSE, because browsers can't set headers on those. Tokens survive server restarts and expire after 30 days. Logout deletes the token *and* closes its open WebSocket/SSE connections; the user's other devices stay logged in.
- **History on any device:** every message and receipt is in the database, so logging in on a new phone (or restarting the server) loads the full history: `GET /api/conversations` then `GET /api/conversations/:id/messages`.
- **The sender comes from the token, never from the message**, so nobody can send as someone else. Only members of a chat can send to it or read it (403 otherwise).

## Additional feature 2: group chat

- Private and group chats share one `conversations` table (`type = 'private' | 'group'`) with a `members` table. Sending, storing, history, missed-message sync and receipts are therefore written once and work for both.
- A group needs a name and at least 2 other registered users; the creator is added automatically. Group creation runs in one **transaction**, so the chat and all its members are saved together or not at all.
- A private chat between two people exists only once: asking again returns the existing chat.
- New group → the server pushes a `conversation` frame to every online member, so it appears on their phones immediately; offline members get it from `GET /api/conversations` when they reconnect.
- Ticks in groups: grey ✓✓ when *every* other member's phone has received it, blue ✓✓ when every other member has read it (`receipts` table, one row per message per member).

## How the database guarantees the transport-layer requirements

- **No duplication:** `messageId` is made by the sending phone (UUID) and is the table's primary key. A resend after a lost ack has the same id, is not stored again, and the sender gets the original ack (`duplicate: true`). Another user reusing the id gets 409.
- **No loss:** the server stores the message *before* sending the ack. The phone keeps it in its outbox until the ack arrives, and resends it after reconnecting.
- **Sync after offline:** every message gets `serverTime` from one strictly increasing clock (never repeats, even within one millisecond or after a restart). The phone remembers the newest `serverTime` it has; on every reconnect it asks `GET /api/messages/missed?since=<that>` and gets everything newer in all its chats, plus messages whose ticks changed (`receipt_time` uses the same clock).
- **Order:** history and sync are sorted by `serverTime`, not by phone clocks, which can be wrong.

## Monitoring

- `GET /api/stats` reports live numbers (online users, open connections, messages since start) and, from the database, stored users, private chats, groups, messages, active sessions and the database file size.

## Testing

- `server/test/db.test.js` (12 tests): password hashing and salts, username rules, login/logout, one private chat per pair, group rules, duplicate `messageId`, strictly increasing clock, missed-message sync, receipts, pins, storage counts.
- `server/test/accounts.test.js` (4 tests, real server): password length, logout closing WebSocket and SSE, other devices staying logged in, stats.
- Run with `cd server && npm test`.

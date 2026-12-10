# Accounts, storage and group chat

This technical reference accompanies the [submission design report](design-report.md). The production server opens its SQLite file when it starts and closes it on shutdown. Existing text and voice history is preserved through migrations. [Database implementation](../server/src/db.js)

| Table | Role |
| --- | --- |
| `users` | Unique normalized usernames, display names, salts, scrypt hashes and presence timestamps |
| `sessions` | SHA-256 token digests, account and creation time |
| `conversations`, `members` | Private or group conversation plus authorized member IDs |
| `messages` | Unique message ID, sender and conversation, payload or ciphertext, timing and voice metadata |
| `receipts` | Per-recipient delivered and read records |
| `pins` | Per-account pinned conversations, capped at three |
| `message_clock` | Durable counter shared by stored messages and receipt changes |

- Registration accepts a normalized username of 3–20 allowed characters and a password of 6–256 characters. It stores a unique random salt and an async scrypt result. Login checks the derived result with a constant-time comparison.
- The server returns a random 192-bit token to native clients. Browser clients receive a same-origin HttpOnly cookie. Sessions expire after 30 days and logout revokes that credential and closes its open streams. Earlier session rows migrate to token digests when the database opens.
- Every conversation and group operation uses the session identity. Private chats are unique for an account pair. A group includes its creator and at least two other existing users, and stores the membership transactionally. Membership is fixed at creation.
- A new message is committed once per UUID. An exact retry returns the original acceptance. Changed content or a different sender conflicts. Stored sender fields and timestamps come from the server.
- Multiple sessions of one account can retrieve the same authorized history. Catch-up returns both newer messages and older messages with changed receipt state. Senders receive aggregate receipts for deliveries and reads by the other members.
- Tests in `server/test/` cover SQLite/account rules, restart, duplicate retries, membership validation, mixed transport, ciphertext history, TLS and storage failures. The [wire contract](../client/API-CONTRACT.md) defines the compatibility boundary.

# Production server

From the root, install Node.js 24+ dependencies with `npm.cmd ci` and start with `npm.cmd start`. The server also supports `npm ci` and `npm start` from this folder. Use the root command to load the root `.env` automatically. [Environment and LAN setup](../README.md)

- `src/server.js` starts the HTTP/HTTPS listeners, serves the browser, handles WS upgrades, SSE and REST, routes messages, maintains presence and publishes live stats.
- `src/db.js` initializes SQLite and owns users, sessions, conversations, members, messages, receipts and pins. The default file is `server/data/chat.db`.
- `src/tls.js` loads or generates the development certificate. Configure paired `TLS_CERT` and `TLS_KEY` for a certificate trusted by phones.
- `test/` covers account and DB logic, production REST/WS/SSE communication, lifecycle and history. Run only this suite with `npm.cmd --prefix server test` after installing root dependencies.
- `bench/` provides the standalone [UDP versus TCP experiment](bench/README.md).

## Request and storage flow

The browser uses a same-origin HttpOnly session cookie. Native and Node test peers use the Authorization header for both HTTP and WS. Passwords are scrypt-hashed with individual salts. A session expires or can be revoked, and logout closes its live connections.

The server derives the sender from that session, validates membership and content, commits a single row for the message ID, pushes a message event, and returns an acceptance acknowledgement. Other devices in the conversation receive the same stored message. Retries of the same payload return the existing acceptance. A new or reconnected client can request the conversation history, or all messages and receipt updates since its last synchronized server timestamp.

WS and POST/SSE share conversation and persistence logic. WebSocket ping/pong and SSE heartbeats help clean up connections while keeping other users active. View active connections, message rates, and database counts at the authenticated `GET /api/stats` endpoint. [Live API contract](../client/API-CONTRACT.md)

The earlier versioned test and demo server lives at the repository root and in sibling modules under `server/`. Run its disposable sample UI with `npm.cmd run demo` at the root. [Verification evidence](../docs/verification.md)

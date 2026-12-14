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

WS and POST/SSE share conversation and persistence logic. Every three seconds the server sends a WebSocket control ping and checks whether each previous ping received a pong. Under normal LAN and server scheduling, a silent connection is detected within about six seconds. Abrupt or normal socket closure releases its recorded connection. HTTP/SSE cleanup uses the response's close event, write failures and a separate 15-second comment and stalled-write check. SSE has no return pong, so TCP can take longer to report a silent network loss. Other clients stay active during cleanup.

Authenticated `GET /api/stats` reports actual active WS and SSE connections, distinct online accounts, accepted messages, rolling transmission rates and database counts. Multiple devices for one account raise the connection count while counting as one online user. Browser Settings polls every two seconds. The native Performance screen schedules polls about three seconds apart after a response. [Live API contract](../client/API-CONTRACT.md)

The earlier versioned test and demo server lives at the repository root and in sibling modules under `server/`. Run its disposable sample UI with `npm.cmd run demo` at the root. [Verification evidence](../docs/verification.md)

# Server — WebSocket + HTTP/SSE + SQLite

The real chat server. It follows [`client/API-CONTRACT.md`](../client/API-CONTRACT.md) and serves the
web app from `../client`, so phones only need one address.

**Additional feature 1: user registration + persistent database storage.**
Every user, session, chat, message and receipt is saved in `data/chat.db` (SQLite).
Restart the server, or log in on a different phone, and the full history is still there.

## Run

```bash
cd server
npm install        # only dependency: ws
npm start          # → prints http://<laptop-ip>:3000
npm test           # end-to-end (both protocols + restart), accounts, and database unit tests
```

It also serves **`https://<laptop-ip>:3443`** with a self-signed certificate (made by `src/tls.js`, saved in
`data/tls/`). Phones only allow the microphone (**voice messages**) on https pages. Each phone shows a one-time
"not private" warning: tap Advanced → Proceed. The connection is still encrypted (TLS); the browser just
can't verify who signed the certificate. Allow Node through the Windows firewall for port 3443 too.

Needs **Node.js 22.13+** (SQLite is built in as `node:sqlite`, so there's nothing to compile).
Options (environment variables): `PORT` (default 3000), `HTTPS_PORT` (default 3443, `off` to disable),
`DB_FILE` (default `data/chat.db`), `TLS_DIR` (default `data/tls`).
To start from an empty database, stop the server and delete the `data/` folder.

## What is where

| File | Job |
|---|---|
| `src/db.js` | All SQL: tables, register/login (scrypt password hashes), chats, messages, receipts |
| `src/tls.js` | Self-signed HTTPS certificate for the laptop's LAN IPs (re-made if the IP changes) |
| `src/server.js` | REST API, WebSocket (`/ws`), SSE (`/sse` + `POST /api/send`), presence, static files |
| `bench/udp-tcp.js` | UDP vs TCP benchmark (advanced option), see [`bench/README.md`](bench/README.md) |
| `test/server.test.js` | Starts the server on a temp DB, chats over both protocols, restarts, checks history |
| `test/accounts.test.js` | Password rules, logout closing WebSocket/SSE connections, stats |
| `test/db.test.js` | Unit tests for `db.js`: hashing, duplicates, ordering, missed-message sync, receipts, groups |

## How it guarantees the requirements

- **No duplicates**: `messages.message_id` is the primary key. A resend with the same id is not stored
  again; the client just gets the original ack (`duplicate: true`).
- **No loss**: the server stores *first*, then acks. The client keeps a message in its outbox until
  that ack arrives, and asks `GET /api/messages/missed?since=` after every reconnect.
- **Order**: `server_time` comes from one strictly increasing clock (also across restarts).
- **Passwords** are never stored. Only `scrypt(password, random salt)` is kept. Login tokens are
  random and kept in `sessions`, so they survive restarts. `POST /api/logout` deletes one.
- **Dead connections**: WebSocket ping every 20 s. A phone that silently left Wi-Fi is dropped, and its
  user shows "last seen".

`GET /api/stats` shows online users, open connections and messages since start.

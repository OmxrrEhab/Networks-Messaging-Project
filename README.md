# LAN Chat · CSEN 503

One laptop hosts a real-time chat server. Team members join the same local network and use a mobile browser or the React Native app. A WebSocket client and an HTTP POST + Server-Sent Events client can exchange messages in the same conversation. The submission targets the [V1 evaluation sheet](docs/project-evaluation-v1.pdf) and the original [project description](Project%20Description.pdf). Registration and persistent storage and group messaging are the proposed graded features, pending team confirmation.

## Start on Windows

Install Node.js 24 or later. From the repository root, run:

```powershell
npm.cmd ci
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm.cmd start
```

On macOS and Linux, use `npm ci`, `cp -n .env.example .env`, and `npm start`. The server creates SQLite tables on first start. Press Ctrl+C to stop it.

1. Open `http://localhost:3000` on the laptop. Register a demo account.
2. Use `ipconfig` on Windows to find the IPv4 address of the interface on the demo network. On each phone, open `http://<laptop-ip>:3000/health`, then open the same address without `/health`. Register distinct accounts and open a private chat.
3. In web settings, select **WebSocket** on one phone and **HTTP POST + SSE** on another. Send messages both ways.
4. To run the native client, install dependencies with `npm.cmd --prefix mobile ci`, then run `npm.cmd --prefix mobile start`. Open the project with a compatible Expo runtime and enter the laptop's chat address. [Native setup](mobile/README.md)

Use the HTTPS address with a certificate trusted by the phones for microphone access and other secure-context features. The generated self-signed development certificate covers the laptop IPs known at startup. Safari and Expo Go may apply different trust rules, and a Wi-Fi or hotspot change can require a new certificate. Verify HTTPS on the target devices in advance. Plain HTTP is suitable for disposable accounts on the isolated demo network. If phone health fails, check the LAN address, private-network firewall allowance and Wi-Fi client isolation. [Demo and physical-device checklist](docs/demo-guide.md)

| Environment variable | Default and use |
| --- | --- |
| `HOST` | `0.0.0.0` listens on all IPv4 interfaces. Use `127.0.0.1` for laptop-only testing. |
| `PORT` | HTTP and WebSocket port, `3000`. |
| `HTTPS_PORT` | HTTPS and WSS port, `3443`. Set `off` to disable. |
| `DB_FILE` | `server/data/chat.db`. Use a separate absolute file path for rehearsal data. |
| `TLS_DIR` | `server/data/tls` for the generated development certificate. |
| `TLS_CERT`, `TLS_KEY` | Provide both PEM paths to use a certificate trusted by demo devices. |

Relative paths in `.env` resolve from the shell's working directory. Start from the repository root. Keep `.env`, local database files and private TLS keys out of Git.

## Features and architecture

| Feature | Implementation |
| --- | --- |
| Real-time private chat and isolated logs | Mobile web and native WebSocket clients, web POST/SSE mode |
| Registration and cross-device history | Salted password hashes, revocable sessions and SQLite history |
| Multi-user groups | Create a group, select at least two other registered users and send to its members |
| Symmetric end-to-end encryption | Enable a shared secret in the conversation, distribute it out of band and unlock on each endpoint |
| Web compared with native | Same accounts, server and WS frames, with an equivalent private-chat workload |
| UDP compared with TCP | Socket-level echo and burst tools with measured latency, rate and delivery |
| Direct peer messaging | WebRTC DataChannel for browser private chat, plus direct TCP chat without a central server |
| Additional UI | Queued offline sends, delivery/read receipts, presence, pinned chats, voice notes and live stats |

```mermaid
flowchart LR
  Browser[Mobile browser] <-->|WebSocket or HTTP + SSE| Chat[Node.js chat server]
  Native[Native app] <-->|WebSocket and HTTP API| Chat
  Chat --> Route[Sessions and conversation routing]
  Route --> DB[(SQLite)]
  Browser <-->|Direct WebRTC DataChannel| Peer[Peer browser]
  Chat -. Signaling .-> Peer
```

The server identifies users from their session, validates conversation membership and saves each message before returning its acknowledgement. A retry uses the same message ID and payload. Clients merge server events and missed history by ID. Delivered and read receipts are separate from the server's storage acknowledgement. In WebRTC mode, the server relays signaling and direct messages stay on the participating endpoints. [Protocol and REST contract](client/API-CONTRACT.md) · [Server and database](server/README.md)

The browser allows 10 seconds for a WebSocket handshake. After two failed fresh attempts it tries HTTP POST + SSE and promotes back after a verified WebSocket reconnect. The server checks WebSocket liveness every three seconds and normally detects an unresponsive established socket within about six seconds. Browser Settings shows the live transport counts, distinct online users and rolling message rates, refreshed every two seconds. [Recovery and physical retest](client/README.md)

## Verify and reproduce

```powershell
npm.cmd test
npm.cmd run benchmark -- --messages 60 --pairs 1,4,8,16,32 --bytes 256 --encryption
npm.cmd run benchmark:udp-tcp -- 500 256
npm.cmd run benchmark:p2p -- 500 256
```

The main benchmark starts its own server with disposable accounts and a temporary file-backed database. The two other benchmarks exercise raw sockets. The earlier versioned fixture remains available with `npm.cmd run demo` and with `--backend fixture` on the main benchmark. [Measurements and verification](docs/verification.md) · [Socket experiments](docs/variants.md) · [Web/native method](docs/web-vs-native.md)

| Path | Contents |
| --- | --- |
| `server/src/`, `server/test/` | Production HTTP, WS, SSE, database, TLS and server tests |
| `client/` | Browser UI, transport selection, reliability, cryptography and WebRTC |
| `mobile/` | React Native client and performance export |
| `tools/`, `server/bench/` | Benchmarks, direct-peer console and fixture tools |
| `server.js`, other `server/*.js`, `test/` | Versioned protocol experiment, transport test helpers and variant tests |
| `docs/` | Course rubric, verification evidence, demo, study and submission materials |

[Requirements matrix](docs/requirements.md) · [Design PDF](docs/design-report.pdf) · [Five-minute demo](docs/demo-guide.md) · [Oral defense](docs/study-guide.md) · [Final integration report](docs/final-report.md)

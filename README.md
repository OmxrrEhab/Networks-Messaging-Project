
# Networks-Messaging-Project

A LAN chat system: phones on the same Wi-Fi chat through a server on a laptop, over two
application-layer protocols (WebSocket, and HTTP POST + Server-Sent Events).

| Folder | What |
|---|---|
| [`server/`](server/README.md) | Node.js server: REST API, WebSocket, SSE, SQLite database, UDP-vs-TCP benchmark |
| [`client/`](client/README.md) | Web app for the phone's browser (served by the server) |
| [`mobile/`](mobile/README.md) | Native app (React Native / Expo) using the same server |
| [`docs/`](docs/web-vs-native.md) | Web vs native comparison |

## Quick start

```bash
cd server && npm install && npm start     # Node.js 22.13+
```
Open the printed `http://<laptop-ip>:3000` on every phone on the same Wi-Fi.

## Additional features

| Feature | Where |
|---|---|
| User registration + persistent database (history on any device) | `server/src/db.js`, `client/js/ui/authView.js` |
| Group chats | `client/js/ui/newChatView.js`, server conversations |
| Symmetric end-to-end encryption | `client/js/e2e.js` |
| Web app vs native mobile app | `client/` vs `mobile/`, see `docs/web-vs-native.md` |
| Advanced: UDP vs TCP performance | `server/bench/` |
| Advanced: peer-to-peer (WebRTC) instead of client–server | `client/js/p2p.js` |

Also: voice messages (🎤, on the https address), WhatsApp-style ✓/✓✓/blue ✓✓ receipts, online / last seen, pinned chats (up to 3), light & dark themes,
offline outbox (no message loss) and messageId de-duplication (no duplicates).

## Server details (Person B)

One laptop serves a shared mailbox to multiple clients. Person B's server supports WebSocket and HTTP POST with Server-Sent Events (SSE). Traffic on either transport reaches recipients connected through either mode. The server commits each accepted message and its mailbox entries to SQLite before sending a receipt.

- [Official requirements and verification](docs/requirements.md)
- [Teammate integration contract](docs/team-contract.md)
- [GitHub workflow and ownership](docs/workflow.md)
- [Test and benchmark evidence](docs/verification.md)
- [Person B study guide](docs/study-guide.md)
- [UDP/TCP and direct-peer experiments](docs/variants.md)
- [Three-page design report draft](docs/design-report-draft.pdf)

## Run the server

Install Node.js 24 or later and use a terminal at the repository root.

```powershell
npm.cmd ci
npm.cmd run demo
```

On macOS and Linux, use `npm` in place of `npm.cmd`. The fixture server listens on `127.0.0.1:3000` by default and prints temporary tokens for `alice`, `bob`, and `charlie`. The three users belong to fixture group `team`. It uses `data/demo.sqlite` by default. Set `DEMO_DATABASE=:memory:` for a fresh mailbox each run. Press Ctrl+C to close network connections and the database.

For the integrated server, copy `.env.example` to `.env`, set `MESSAGING_SERVICES` to the team's adapter module, then run `npm.cmd start`. Set `MESSAGING_DATABASE` to the production mailbox path. The adapter supplies account and group checks and can serve the same-origin mobile web app and account routes. The adapter contract is documented separately.

| Setting | Purpose |
| --- | --- |
| `HOST` | IP or host to bind. The CLI defaults to `127.0.0.1`. Use the laptop LAN IP or `0.0.0.0` for the Wi-Fi demo. |
| `PORT` | HTTP and WebSocket port. Defaults to `3000`. |
| `MESSAGING_DATABASE` | Integrated SQLite mailbox, default `data/messages.sqlite`. |
| `DEMO_DATABASE` | Fixture mailbox, default `data/demo.sqlite`. |
| `MESSAGING_SERVICES` | Path to the team identity, directory, and application adapter module. |
| `TLS_CERT`, `TLS_KEY` | PEM files for HTTPS and WSS. Configure both together. |
| `TRUSTED_ORIGIN` | Exact browser origin when it differs from the server's request host, including scheme and port. |

### Phone connection on Wi-Fi

1. Join the laptop and phones to the same Wi-Fi network. Run `ipconfig` and find the Wi-Fi adapter's IPv4 address. On the laptop, set `HOST` to that address or `0.0.0.0`.
2. Start the fixture server or integrated app. Open `http://<laptop-ip>:3000/health` on each phone to check reachability. With TLS, use HTTPS and a certificate the devices trust.
3. Use the team's client to authenticate, select each transport, exchange messages, and test reconnection. Use different accounts on separate phones.
4. If health works on the laptop and fails on the phones, check the listening address, firewall permissions for the private network, and Wi-Fi client isolation.

For a fixture-only rehearsal, open `http://<laptop-ip>:3000/demo/chat` on both phones, using the configured port if it differs. Paste the `alice` token on one phone and the `bob` token on the other, then choose a transport and sign in. To rehearse replay, disconnect one phone, send it a message, and reconnect it without closing the page. The fixture chat keeps its received cursor for that page session.

The fixture server supports HTTP for an isolated lab network. The integrated browser app should use HTTPS and a secure session cookie. An encrypted message payload protects message content. TLS protects session credentials and transport traffic.

### Manual protocol check

Replace `<bob-token>` and `<alice-token>` with the tokens printed by the fixture process. Keep the SSE command running while you send the message from a second terminal.

```powershell
curl.exe -N -H "Authorization: Bearer <bob-token>" "http://127.0.0.1:3000/api/v1/events?after=0"
```

```powershell
$headers = @{ Authorization = 'Bearer <alice-token>' }
$send = @{
  clientMessageId = [guid]::NewGuid().ToString()
  to = @{ kind = 'user'; id = 'bob' }
  payload = @{ kind = 'text'; text = 'Hello from POST' }
} | ConvertTo-Json -Depth 4
Invoke-RestMethod -Method Post -Headers $headers -ContentType 'application/json' -Body $send -Uri 'http://127.0.0.1:3000/api/v1/messages'
```

Bob sees a named SSE `message` event. Stop the stream, send a second message, and reopen it using the last saved sequence as `after`. The second message is replayed automatically. Fetch `/api/v1/history` to inspect the mailbox or `/api/v1/metrics` to inspect live statistics. Both require a session.

To check WebSocket to SSE on the laptop, open `http://127.0.0.1:3000/health` in a browser. Run this in that page's developer console and keep Bob's SSE stream open.

```js
await fetch('/demo/session', {
  method: 'POST',
  headers: { Authorization: 'Bearer <alice-token>' },
});
const ws = new WebSocket('ws://' + location.host + '/ws?after=0');
ws.onmessage = ({ data }) => {
  const frame = JSON.parse(data);
  console.log(frame);
  if (frame.event === 'ready') {
    ws.send(JSON.stringify({
      v: 1, op: 'send', requestId: 'manual-send',
      clientMessageId: crypto.randomUUID(),
      to: { kind: 'user', id: 'bob' },
      payload: { kind: 'text', text: 'Hello from WebSocket' },
    }));
  }
};
```

Use `wss:` when the page is HTTPS. Close the socket with `ws.close()`.

## Architecture

```mermaid
flowchart LR
  Phone1[Phone client] <-->|WebSocket frames| WS[WebSocket adapter]
  Phone2[Phone client] -->|HTTP POST| HTTP[HTTP adapter]
  HTTP -->|SSE stream| Phone2
  WS --> Router[Messaging service]
  HTTP --> Router
  Router --> Directory[Account and group adapter]
  Router --> SQLite[(SQLite mailbox)]
  SQLite --> Registry[Active stream registry]
  Registry --> WS
  Registry --> HTTP
```

- **Network and transport.** The laptop listens on one TCP port. The clients use a Wi-Fi address and keep a reusable WebSocket or HTTP stream open. WebSocket ping/pong and SSE comments help detect disconnected or stalled clients.
- **Application.** The WebSocket endpoint accepts versioned JSON commands and emits correlated responses and push events. The HTTP implementation uses method, URL, JSON body, and status codes for requests, and named SSE frames for push delivery. Both share routing and storage rules.
- **Session.** The server gets the sender from a verified Bearer token or same-origin `session` cookie. Account lookup and group membership use injected adapters. The server enforces audience checks before accepting each new message.
- **Persistence.** SQLite is embedded and uses an atomic message-plus-mailbox transaction. A client-generated identifier lets the sender retry an ambiguous result. Each mailbox includes its user's received and sent items, which supports synchronized conversation history across devices.
- **Delivery.** A newly attached stream emits `ready` and queries mailbox rows after the client's saved sequence. The same ordered reader handles live wake-ups. The client persists and deduplicates entries before advancing its cursor. Recipient ACKs are idempotent and separate from server acceptance.
- **Security.** Text and encrypted envelopes have size limits. When encryption is enabled, ciphertext and its metadata pass through the server unchanged. The team's client handles encryption, decryption, and keys.
- **Measurement.** The server tracks active streams, accepted and repeated sends, acknowledgement requests, emitted entries, and recent transmission rates. The benchmark measures same-clock sender-to-recipient latency, delivered throughput, and delivery success on matching workloads.

Node.js runs the HTTP and WebSocket handlers on one event loop. `ws` implements WebSocket framing and Node supplies HTTP, test runner, timers, cryptographic UUIDs, and embedded SQLite. This stack keeps deployment on the demo laptop self-contained. [Node.js SQLite API](https://nodejs.org/api/sqlite.html) · [ws documentation](https://github.com/websockets/ws/blob/master/README.md)

## Test and compare

```powershell
npm.cmd test
npm.cmd run benchmark
npm.cmd run benchmark:udp-tcp
npm.cmd run benchmark:p2p
```

The automated harness tests the actual transports and mailbox using test identity and group adapters. The WebSocket/SSE comparison uses the same payload and concurrency settings across modes. See [the verification matrix](docs/requirements.md) for test evidence and outstanding phone or teammate checks.

## Repository layout

| Path | Role |
| --- | --- |
| `server.js` | CLI setup, environment configuration, adapter startup, and shutdown. |
| `server/` | HTTP/WS/SSE handlers, validated protocol, routing, stream registry, mailbox, and metrics. |
| `test/` | Automated scenarios and test adapters. |
| `tools/` | Fixture server and chat page, messaging benchmark, and separate UDP/TCP and peer-to-peer experiments. |
| `docs/` | Requirements, handoff, workflow, evidence, and evaluation preparation. |
| `.env.example`, `package.json`, `package-lock.json` | Local startup options, scripts, and dependency versions. |

Account registration, production group management, client-side encryption, and the mobile web and native interfaces are team integration work. For a complete demo, verify those components, then rehearse live messaging and the selected comparisons using the actual laptop and phones.


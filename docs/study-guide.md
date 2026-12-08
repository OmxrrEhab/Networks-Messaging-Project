# Person B evaluation study guide

## One-minute explanation

Walk through an example where Alice sends from WebSocket and Bob receives through SSE. Alice's command reaches the WebSocket adapter. The server verifies her session and validates the JSON. It resolves Bob through the user directory, then commits the message and both mailbox rows to SQLite in a single transaction. Alice gets an acceptance receipt and Bob's SSE stream is woken. The stream reads Bob's pending rows in sequence and emits a named event. Bob's client saves the event and sends a recipient ACK. If Bob's phone disconnects, the same reader resumes after his saved cursor when he reconnects.

## Code tour

| File | Functions and concepts to explain |
| --- | --- |
| `server.js` | `main` loads the account and group adapter. `launch` validates configuration, opens SQLite, optionally reads the TLS key and certificate, and starts the listener. Its `stop` closes connections before closing SQLite. `manageShutdown` wires the process signals. |
| `server/create-server.js` | `createMessagingServer` composes the adapters. `handleHttp` dispatches the HTTP API, `upgrade` authenticates a WebSocket before handing off to `ws`, and `attachSocket` queues commands in arrival order per socket. `sessionToken`, `authenticate`, and `checkOrigin` connect identity, expiry, and browser origin to the transport. |
| `server/protocol.js` | `validateSend` normalizes destination and payload. `readJson` bounds body size and checks media type and UTF-8. `socketOperation` checks version and command fields. `getPage` validates a reconnect cursor and history limit. |
| `server/messaging-service.js` | `send` checks an earlier client ID, resolves the audience, calls the mailbox transaction, and wakes live streams. `acknowledge` changes only the current user's mailbox row. `history` pages that user's mailbox, including sent and received messages. |
| `server/mailbox.js` | `createMailbox` declares the two tables and prepares queries. `accept` executes the message and fanout as one transaction. `findByClientId` supports retry. `list` performs keyset pagination. `ack` keeps the first ACK timestamp. |
| `server/connections.js` | `open` registers a stream and emits `ready`. `notify` wakes the registered streams of affected users. `wake` schedules one mailbox reader per stream. `pump` revalidates sessions before each delivery page and updates the transient cursor as writes finish. `heartbeat` checks liveness and revalidates idle sessions. |
| `server/metrics.js` | `createMetrics` records acceptances, retries, ACK requests, and emitted events. `snapshot` combines totals and one-second buckets with live connection counts. |
| `tools/demo-server.js` | `main` launches isolated test accounts and a test group. It prints short-lived tokens and uses a separate test database. `POST /demo/session` exchanges a fixture bearer token for the test browser cookie. `/demo/chat` rehearses cross-transport exchange and cursor replay in one open page. |
| `tools/benchmark.js` | `runCase` creates a fresh test server and warms up connections. `runRounds` keeps the chosen number of sender lanes active. `attemptMessage` measures acceptance and recipient event arrival with one monotonic clock. `summarizeAttempts` calculates latency, throughput, and delivery success. |
| `tools/variants/compare.js` | Runs equal-size request/reply measurements for UDP and TCP and for direct and relayed TCP. Uses a fixed timeout and reports RTT, success, and fulfilled round trips per second. |
| `tools/variants/peer.js` | Creates a direct TCP chat between two terminals. One peer listens and the other connects. Either can send after the connection is established. |
| `tools/variants/tcp-lines.js` | Buffers bytes until a newline delimiter, so partial or combined TCP reads produce complete lines. Bounds line length. |
| `test/fixtures.js` | Provides temporary identities, group membership, and clients that parse WS events and SSE frames. Transport tests and the benchmark share these test helpers. |
| `test/transport.test.js` | Covers transport interoperability, validation, access controls, retry, recovery, ordering, sessions, and cleanup. |
| `test/mailbox.test.js` | Forces a fanout database failure and checks that both the message and every mailbox row are rolled back. |
| `test/metrics.test.js`, `test/startup.test.js` | Verify rate-bucket expiration, listener and database failure cleanup, and IPv6 startup and shutdown. |
| `test/variants.test.js` | Covers TCP frame boundaries, both comparison paths, and two direct peer processes. |
| `package.json`, `package-lock.json` | Declare scripts, the Node version, and the resolved `ws` dependency. `npm ci` uses the lockfile. |
| `.env.example`, `.gitignore` | Document startup settings and keep credentials, local databases, and dependencies out of Git. |
| `docs/` and `README.md` | Explain interfaces, setup, official requirements, measured results, ownership, and the assessment checklist. |

## Questions and answers

**How does a phone find the server?** The laptop binds a Wi-Fi-facing address and port. The phone uses the laptop's IPv4 address on the same LAN. The configured access point must allow its clients to reach one another. Check `/health` before investigating the chat or session setup.

**What is the difference between the two application protocols?** WebSocket starts with an HTTP Upgrade. After the handshake, both sides send frames on one bidirectional TCP connection. The messaging protocol adds its own JSON version, operation, and request ID. The HTTP mode uses a POST and status code for each request, while a separate long-lived GET streams named SSE events in the other direction. SSE uses text frames separated by blank lines and can carry event IDs. WS can be convenient for frequent two-way commands. POST/SSE uses familiar HTTP requests and browser EventSource semantics, with separate connection and error handling.

**Why share the routing service?** Both transports call the same rules for authentication-derived sender IDs, audience resolution, SQLite acceptance, acknowledgement, and history. The framing differs across adapters. A WS sender can reach an SSE recipient because both use the same mailbox and wake the same active-user registry.

**How are audiences chosen?** For a private send, the directory checks the destination account. For a group send, the group adapter checks that the sender may send and returns the current member IDs. SQLite records the fanout at acceptance time. The sender receives their own mailbox entry for history and multi-device synchronization. Later membership changes affect new messages.

**Why is a sender receipt different from a recipient ACK?** The sender receipt confirms the server committed the message. A recipient's ACK confirms that account's client processed it and can be sent after local storage. A WS send callback or SSE write shows a write completed on the server side. The client can still disconnect before reading it.

**What if the connection drops after SQLite commits and before the sender sees the receipt?** The sender should persist an outbox entry before first sending it and retry with the same client ID and payload. The server returns the original message ID and sequence for identical content. A different payload with that reused ID is a conflict. The database unique constraint is scoped to sender ID and client message ID.

**How is a halfway failure handled?** The message row and all mailbox rows are in the same transaction. A failure rolls back the entire batch. The sender receives success after commit, so a restart after acceptance still leaves the recipient mailbox available on disk.

**How does a client reconnect without gaps?** The client persists items and its last applied sequence per account and server. Opening the stream with that sequence as `after` starts replay automatically. The stream's single reader drains backlog and live wake-ups using the same sorted query, including messages accepted during replay. Sequence gaps are normal because the sequence is global and each user sees only their own mailbox.

**Can the same event appear twice?** A client may reconnect before recording the cursor and see an entry again. Use the server message ID as the local record key and apply a replay idempotently. Separate devices under one account keep separate cursors. ACK retries keep the first ACK time.

**How does the server identify a closed socket?** WS uses close events and ping/pong. SSE uses stream close events and periodic comments that keep the response active. A stalled stream is removed, and other connections continue using their own delivery readers. A new stream can recover from the stored mailbox.

**What does the server see for encrypted messages?** It sees sender, destination, timing, and the opaque encrypted envelope. It validates the declared fields and limits, then stores and forwards them. The web and native clients handle keys and cryptographic checks. HTTPS/WSS protects credentials and transport metadata between each client and the server.

**How are the three primary metrics calculated?** The same-process benchmark records a monotonic timestamp before send and when each intended receiver parses the matching event. Mean latency averages those differences in milliseconds. Throughput divides observed unique recipient deliveries by measured elapsed seconds. Success divides observed unique deliveries by expected deliveries within the stated timeout. Sender echoes and setup are excluded. Compare the same payload and concurrency settings.

**What conclusions are supported by the measurements?** The recorded localhost runs exercise the real protocol parsers and in-memory SQLite with test sessions. Device clocks, phone radios, Wi-Fi conditions, browser rendering, TLS overhead, and disk commit latency can change results. Describe the measured setup and rerun with the actual demo devices before making claims about them.

**How do the separate comparisons work?** The UDP/TCP benchmark measures replies to equal payloads via the same IPv4 loopback interface. The direct/relay benchmark sends the same application payload over a one-hop TCP path or a two-hop TCP relay. The independent peer chat uses a direct TCP connection and validates line framing. Consult the measured results for timeout, workload, and transport details.

**What can be improved after this implementation?** The current server runs as one process and allocates mailbox sequences on one SQLite database. Account and group storage, client encryption, and device state depend on the team's adapters. Main-app production measurements will need physical phones and the integrated service. Demonstrate these dependencies explicitly and identify the files each teammate owns.

## Demo rehearsal

- [ ] Join all team phones to the same Wi-Fi and confirm `/health`.
- [ ] Sign in as different users and pre-open the client screens the demo needs.
- [ ] Send in both modes and show a mixed-protocol example.
- [ ] Disconnect a phone, send another message, reconnect it, and show synchronization without refresh.
- [ ] Show the monitoring counters, history, group fanout, and the additional functionality implemented by the team.
- [ ] Explain one measured comparison and name the workload, unit, and environment.
- [ ] Verify the appointment, GitHub link, printed PDF, and each member's ability to walk through their own code.

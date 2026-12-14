# Network and application protocols
## 1. System and wire contracts

- The laptop runs Node.js and file-backed SQLite. Each phone joins the same Wi-Fi and opens the laptop's IPv4 address on HTTP port 3000 or trusted HTTPS port 3443. Both chat protocols use TCP. TLS protects HTTP, SSE and WebSocket on the HTTPS listener.
- WebSocket upgrades at `/ws` to a persistent full-duplex connection. Browser requests use a same-origin HttpOnly cookie and the native app uses a Bearer token. The server authenticates the connection, derives the sender and checks conversation membership for each send.
- A WebSocket text frame carries a UTF-8 JSON object. A `message` envelope has `type` (operation) and `payload`. Its `messageId` is the sender's retry UUID, `conversationId` selects the chat, `text` is the content and `sentAt` is the client timestamp. `encrypted` and `nonce` identify a protected payload. `kind`, `mime` and `durationMs` describe voice clips when present.
- The server pushes `message` envelopes with the stored payload, sender identity and `serverTime` for ordering. `ack` carries the message ID and server time after storage. `nack` carries the ID when available, error and status. A `receipt` identifies the chat, message IDs and delivered/read state. A `signal` contains the peer target and signaling data. The `ping`/`pong` pair echoes `requestId` to verify the chat path.
- HTTP POST + SSE submits the same JSON envelope to `POST /api/send`. HTTP 200 carries the storage `ack`. A rejection uses an HTTP error status and a JSON `error`. Receipts and signaling use `POST /api/receipt` and `/api/signal` respectively. The browser's authenticated `GET /sse` remains open for `{type, payload}` message pushes and other typed events. Each SSE event uses `data: <JSON>` followed by a blank line. Comment lines provide keep-alives.
- WebSocket multiplexes commands, replies and server events on one duplex connection. POST + SSE returns submission results on each request and delivers events separately on the one-way stream. Both carry the same chat semantics and can exchange messages through the same server.
- The server's WS control ping runs every 3 seconds, with approximately 6 seconds to detect a silent connection. SSE cleanup follows TCP closure and write progress. Browser WS upgrade attempts get a separate 10 seconds. The browser tries SSE after two failed fresh attempts and promotes to WS after the matching probe reply.
- Settings and native Performance read authenticated statistics. Connection counts reflect actual WS and SSE streams. Online users are distinct accounts. Accepted-message and delivery rates use rolling 60-second counts.

<!-- pagebreak -->

# Reliability and the proposed graded features
## 2. Registration, persistent storage and group chat

- Registration and storage. A user registers, signs in and can read their complete authorized chat history on a second device. Accepted messages persist across server restarts.
- The server salts and scrypt-hashes passwords, rejects a wrong password, and issues revocable session tokens stored as digests. SQLite stores each accepted message once by UUID and commits before ACK. Browser and native clients query the same account history with their own authenticated sessions.
- Storage limits. The configured SQLite file must be retained for restart recovery. History access needs an authenticated session and network reachability. The current history endpoint returns the whole conversation. Successful direct WebRTC notes are in endpoint history only.
- Group messaging. The creator selects at least two others. Each member gets a separate group conversation and the same accepted message. An offline member gets missed messages on returning. The group stays separate from private histories.
- The server creates one group and its membership rows in one transaction. It stores one message row per ID, routes updates only to members and checks membership on history and receipts. The group ID is distinct from private conversation IDs. A browser or native client requests missed messages by cursor and merges them by UUID.
- Group limits. Membership is fixed at creation. Offline delivery resumes when the client can reach the server. Group messages use server routing. Direct WebRTC applies to private browser chats.
- A sender queues the UUID and payload before transmission. A retry with matching content receives the original acceptance. The server rejects conflicting reuse. Storage ACK, recipient delivery and read receipts represent separate events. A catch-up cursor advances only after a complete history snapshot, and messages display in server order.
- The four other implemented features are symmetric secretbox encryption with an out-of-band key, web/native interoperability and comparison, a raw UDP/TCP echo experiment, and direct browser WebRTC after server signaling. The UDP experiment covers socket-level echo and burst workloads. Details are in the repository verification notes.

<!-- pagebreak -->

# Measured performance
## 3. Methods, results and interpretation

- Production benchmark. Windows, Node.js 26.13.0, IPv4 loopback on one host and one process. The probes and server were colocated, with no AP distance. TLS was off. Each case used a fresh file-backed SQLite database, 256-byte plaintext, 5 warm-ups and 60 measured sends per sender. Setup and registration are outside the measurements.
- Delivery latency is mean milliseconds from send submission to observation of the unique recipient event on one monotonic clock. Throughput is unique recipient deliveries divided by elapsed measurement seconds, including waits. Success is the share of intended deliveries received within 4 seconds. Sender echoes and storage ACKs are excluded.

| Protocol and private workload | Live clients | Mean latency (ms) | Deliveries/s | Success |
| --- | ---: | ---: | ---: | ---: |
| WebSocket, 1 pair | 2 | 2.271 | 431.7 | 100% (60/60) |
| POST + SSE, 1 pair | 2 | 2.609 | 378.1 | 100% (60/60) |
| WebSocket, 32 pairs | 64 | 34.238 | 934.0 | 100% (1,920/1,920) |
| POST + SSE, 32 pairs | 64 | 52.591 | 606.9 | 100% (1,920/1,920) |

- Latency increased at higher concurrency as sends shared the event loop and SQLite. Throughput rose because more concurrent pairs delivered during the measurement window. WS had lower latency and higher throughput in these rows, while the ordering reversed at 32 clients in the full run. All 8,160 intended deliveries arrived by deadline across 16 cases. These are loopback observations.
- Group comparison. Three private submissions and one group submission each targeted the same three recipients in their own measured cases. Both delivered 180/180 per mode. One group write and fanout delivered about 2.7 times as many recipient events per second as the three WS private submissions in this run.
- Physical iPhone 13 comparison. Safari and React Native in Expo Go each supplied 20 unencrypted private WS RTTs on the same handset and server. This interval starts at first dispatch and ends at the sender's storage ACK. Safari mean/p95 were 23.9/28.0 ms. Expo Go mean/p95 were 45.8/52.2 ms. The Safari mean was 47.8% lower in this setup. Payload size and AP distance were unreported. The native result applies to Expo Go.
- Additional comparisons and reproducible commands are in `docs/verification.md`, `docs/variants.md` and `docs/web-vs-native.md`.

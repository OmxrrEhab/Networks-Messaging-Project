# Real-time LAN messaging
## 1. Network and application design

- One laptop runs Node.js and SQLite. Each phone joins the same Wi-Fi and opens the laptop's LAN IPv4 address. Clients can confirm IP and port reachability at the public health route.
- The production service binds to a configurable address. The default HTTP port is 3000. HTTPS and WSS share port 3443 when enabled and use a certificate trusted by participating devices.
- Both central modes use TCP. A WebSocket upgrade opens a persistent full-duplex connection. HTTP POST uses independent request and response exchanges, while one long-lived SSE response carries server events.
- WebSocket uses one UTF-8 JSON object per frame. A message command carries a type, conversation ID, client message ID and payload. The server responds with the correlated message ID, server time and acceptance status.
- HTTP POST submits the message JSON to the send route. HTTP status and the response body carry acceptance. The SSE stream pushes blank-line-delimited data records for messages, presence, receipts and chat updates.
- Both modes share session checks, conversation routing and storage. WebSocket ping/pong and SSE heartbeat comments monitor connections. Closing one client's socket releases its entry while other clients keep communicating.
- The authenticated statistics route exposes active transport counts, accepted messages, forwarded events and rolling rates. The web settings and native performance views display current server metrics.
- Production modules live in server/src, client and mobile. The root starts the integrated service. Network benchmarks and isolated peer tools live in tools.

<!-- pagebreak -->

# Reliability and additional functions
## 2. Accounts, messaging and endpoint security

- Registration stores a salted scrypt password hash in SQLite. Random, revocable login tokens are stored as digests. Web uses an HttpOnly session cookie. Native uses a Bearer header and device secure storage.
- SQLite joins accounts and conversations through membership. The server derives sender identity from the session and checks membership for sending, history and receipts. Group creation persists all members in one transaction and enables live delivery and catch-up.
- Each client queues a message with a UUID before sending. The server commits before ACK. A matching retry gets the original acceptance. Conflicting reuse is rejected. Recipient delivery and read receipts are independent of server acceptance.
- On reconnect, the client requests missed entries and receipt updates after its synchronized cursor and merges by ID. Server timestamps determine order. The same account can open full server-stored history on a second device.
- Both clients use symmetric XSalsa20-Poly1305 secretbox with a shared conversation secret and fresh 24-byte nonce. The endpoints encrypt and decrypt. Server history holds ciphertext and nonce for encrypted messages. TLS protects the session and other transport data.
- The mobile browser and React Native app share the same WebSocket and account APIs. Web uses DOM and browser storage. Native uses platform views, AsyncStorage for chat state and secure storage for credentials and keys.
- UDP/TCP compares matching application payloads using actual datagrams and length- or line-framed TCP. Direct WebRTC connects browser peers after server signaling. The standalone TCP peer tool requires only two endpoints.
- Team A owns client flows, B owns networking and experiments, and C owns accounts and database integration. AI assisted the final integration review, implementation, tests and documentation. Each team member validates and explains the code.

<!-- pagebreak -->

# Measured performance
## 3. Workload, comparisons and verification

- Production Node.js v26.13.0, Windows IPv4 loopback, fresh file-backed SQLite per case and TLS off. Same process and monotonic clock for all probes. Each sender used five warm-ups and 60 measured sends of 256 bytes.
- Mean latency is sender submission to unique recipient event. Throughput is unique deliveries per measured second. Delivery success is the fraction of intended deliveries received within 4 seconds. Sender ACKs are tracked separately.
- WebSocket, 2 clients. Mean latency 2.271 ms, 432 deliveries/s, 60/60 delivered. POST/SSE, 2 clients. Mean latency 2.609 ms, 378 deliveries/s, 60/60 delivered.
- WebSocket, 64 clients. Mean latency 34.238 ms, 934 deliveries/s, 1,920/1,920 delivered. POST/SSE, 64 clients. Mean latency 52.591 ms, 607 deliveries/s, 1,920/1,920 delivered.
- All production cases delivered 8,160/8,160. One group submission to three peers delivered about 2.7 times as many recipient events per second as three private submissions over WebSocket in this run.
- In the 500-round socket tests, TCP/UDP mean RTTs were 0.0724/0.0532 ms. Direct/relayed TCP mean RTTs were 0.0701/0.0900 ms. All variants returned 500/500 echoes on loopback.
- Chromium loopback UI probes showed 50/50 delivered in each of the WebSocket relay, direct WebRTC and encrypted WebSocket conditions. Mean visible delivery times were 34.60, 34.37 and 37.32 ms respectively.
- On the same physical iPhone 13 and messaging server, Safari and React Native in Expo Go each recorded 20 RTT samples. Both used WebSocket for private chat with message encryption disabled.
- Handset RTT measures first WebSocket dispatch through the server storage ACK on the sending phone. Safari averaged 23.9 ms with p95 28.0 ms. Expo Go native averaged 45.8 ms with p95 52.2 ms. The Safari mean was about 47.8% lower relative to the Expo Go mean in this run.
- The handset result applies to one device and the Expo Go development host. A standalone release build was outside the measurement scope. Native functionality and live server statistics were verified on this iPhone.
- Automated server, browser and native tests passed, and Android/iOS bundles compiled. The timed team demo remains a rehearsal task. Reproduction and measurement details are in docs/verification.md and docs/web-vs-native.md.

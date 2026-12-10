# Oral defense guide

Each member has one minute. Explain a concrete behavior, point to the module that implements it, and cite one observation. Everyone should be able to trace a send through the UI, client transport, server, database and receiving screen.

## Shared architecture

- **Link and network.** The Wi-Fi access point puts the laptop and phones on a reachable LAN. The phone uses the laptop's LAN IP and port. `/health` checks reachability before account or chat logic is involved.
- **Transport and application.** TCP underlies both production modes. WebSocket upgrades one HTTP connection and uses full-duplex, discrete JSON frames. HTTP POST sends a separate command and uses the HTTP response as its acceptance acknowledgement. SSE carries downstream JSON data on a long-lived HTTP response. The application defines frame fields, validation, membership and retry rules on top.
- **Send path.** UI → local outbox with a UUID → selected transport → authenticated server request → membership validation → SQLite commit → acceptance plus recipient events. The server sends to every connected device of a recipient. On reconnection each device asks for missed history using the last synchronized cursor and merges by ID.
- **Delivery semantics.** Acceptance confirms storage. Delivery confirms receipt by a recipient application, and read means that application opened and marked the chat. A group shows all-recipient delivery or read only when each other member reports it.
- **Persistence.** `users` holds salted password digests. `sessions` binds a credential to its account. `conversations` and `members` define the audience. `messages`, `receipts` and `pins` retain history, delivery/read state, and per-user pinned chats.
- **End-to-end encryption.** Both endpoints derive the same 32-byte secretbox key from the shared conversation secret and context. A fresh 24-byte random nonce gives fresh encryption for each message. XSalsa20-Poly1305 encrypts and authenticates the payload. The backend can see sender, audience, timing, nonce and ciphertext length.
- **Direct path.** Browser peers exchange signaling through authenticated server routes and establish a WebRTC DataChannel. ICE chooses a reachable path. SCTP carries ordered reliable application messages over DTLS. A direct peer ACK has a different endpoint from an acceptance ACK returned by the server. The separate TCP console mode establishes one stream between two peer processes.
- **Comparison.** Mean recipient latency is elapsed milliseconds from submission to the recipient probe observing a message on the same clock. Throughput is unique received events per measured second. Success is expected deliveries observed before a fixed deadline. The web/native comparison uses the sender's monotonic clock from the first WebSocket transmission attempt to the matching server acceptance ACK.

[Live API contract](../client/API-CONTRACT.md) · [Measured results](verification.md) · [Design PDF](design-report.pdf)

## Questions every member should practice

**If the server commits a message and the connection closes before the ACK, why is it safe to retry?** The app retries the stored payload and same UUID. The unique ID and matching-content check return the original acknowledgement for a repeated submission. There is one stored message. An ID reused for different content is rejected.

**Why keep a backfill cursor separately from the last message received live?** A live event can arrive while a history request is in flight. Advancing the cursor to that live event can skip older missed messages. The client advances from the successful catch-up response and merges events by ID.

**Why is TLS still relevant when a message uses symmetric encryption?** TLS authenticates the service when the certificate is trusted and protects the session credential, app downloads and other API data in transit. The chat secret protects opted-in payloads even from the server's persisted message view. The group still needs a trusted out-of-band way to distribute its secret.

**Why can web and native share history?** Conversation membership and canonical messages live on the same SQLite-backed service. Each client authenticates independently with the same account. Opening the conversation retrieves the same server-stored records.

**How can the measured P2P path differ from the central architecture?** Direct traffic has one peer link after setup. Central routing uses upstream and downstream connections and persists data, so availability and cross-device history differ. The direct/relay echo experiment holds framing and endpoints constant to isolate an extra hop.

**What does packet loss mean in the UDP/TCP demonstration?** It means an application echo missed the observation deadline. A TCP stream provides ordered reliable bytes while the connection remains valid. UDP provides datagrams, so an app that depends on acknowledgements, ordering or recovery adds those rules itself.

**What does a local benchmark establish?** It exercises the specified workload on one host. It supports a comparison for that run. Physical link conditions, phones, OS scheduling and TLS may change latency or delivery when the same protocol is deployed over Wi-Fi.

## A · Web and native clients

- **Where does reconnect get initiated?** Check `client/js/transport/` and `mobile/src/connection.js`. The application triggers a catch-up cycle and resends queued messages after reconnect. The browser offers a WS/SSE selector. Native WS provides the matched comparison path.
- **How does UI avoid duplicate and stale entries?** The stores merge by ID and separate account-scoped state. Transport/session transitions prevent obsolete asynchronous work from writing into the new account. Delivery status comes from server or peer receipt events.
- **Where do measurement and render costs differ?** Browser uses the DOM. Native uses platform views and a JS runtime. Compare the same server path and acknowledgement boundary, and label startup clocks separately.
- **What did the physical comparison measure?** Safari and React Native through Expo Go ran on the same iPhone 13, with the same server and unencrypted private WebSocket messages. Each recorded 20 sender-to-server-ACK RTTs. Safari measured 23.9 ms mean and 28.0 ms p95. Expo Go measured 45.8 ms mean and 52.2 ms p95. Safari's mean was about 47.8% lower in this run. [Physical comparison](web-vs-native.md)
- **How should we interpret the comparison?** It describes one handset, server, workload, and 20 samples per app. Expo Go is the host used for the native run. A standalone release build would need its own measurement. The test also confirmed native app functionality and live server statistics on the handset.

## B · Networking and experiments

- **How are TCP and application protocols distinguished?** The main modes both run on TCP. WebSocket and HTTP/SSE define different framing, message direction and acknowledgement rules above TCP. UDP/TCP experiment uses UDP datagrams and TCP framing directly.
- **What happens when one stream closes?** Its connection entry and heartbeat are cleared. Other sessions remain in the registry and keep exchanging messages. Multiple sessions for one user each receive their own authorized events.
- **How did you measure scaling?** Run `tools/benchmark.js` with multiple sender–recipient pairs. Match payloads, rounds, warmups and deadline across modes. Use one monotonic clock and count unique recipient events.
- **What route does peer traffic take?** Server authenticates signaling. In working direct mode, WebRTC carries P2P messages between browsers. The raw TCP peer option needs a known address and does not use signaling or the chat server.

## C · Accounts, database, and crypto

- **What is the credential flow?** Registration salts and hashes a password with scrypt. Login compares the derived result and issues a random revocable credential. Browser sends an HttpOnly session cookie and native sends a Bearer header.
- **Where is access enforced?** Server derives identity from the session and checks membership before history, messages or receipts. The creator is included in the group. The server sorts timeline data with its monotonic storage timestamps.
- **What happens with a missing or wrong conversation secret?** Clients cannot authenticate the ciphertext with the wrong key and show a locked message. The key is kept on endpoints. Older encrypted history requires its original secret.
- **How do group receipts avoid asking the sender to ACK its own send?** Recipients are the other members. Store one receipt per recipient/message pair and update delivered/read state idempotently.

## Rehearse the assessment

Each member should explain one owned file, trace one cross-module interaction and reproduce one real test or observation. Review the [five-minute demo and phone checks](demo-guide.md), the [requirements matrix](requirements.md), and the limits of the measured experiments. AI-assisted review, edits and documentation were used in final integration. Each team member remains responsible for validating their contribution and explaining it to the TA.

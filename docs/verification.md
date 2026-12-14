# Verification and measured results

## Automated coverage

| Suite | Result | Evidence scope |
| --- | --- | --- |
| Server, core and networking variants | 56 passed | Production account, hashing, wrong-password rejection, restart, authorized replay, WS/POST/SSE, ciphertext, TLS, loss and duplicate checks. Added two socket cleanup regressions covering a silent peer, both stats counts, and communication between surviving clients. Includes the versioned fixture and raw-socket variant suites. |
| Chromium production browser suite | 30 passed | Playwright desktop and iPhone profiles, mixed-protocol chat, refresh, recovery, stats, queue, encryption, WebRTC, history and simulated microphone. New cases verify exact text under rapid and simultaneous mixed sends, idle and joining clients, private isolation, and exactly-once offline group replay. |
| WebKit refresh and recovery suite | 23 passed | All WebKit-targeted tests in desktop and iPhone profiles, including both new message integrity and group regressions. The separate Chromium media and integrated performance tests use Chromium-specific setup. |
| Native | 12 passed | Live server with platform storage and lifecycle interfaces substituted in Node. Covers restart, persisted outbox, group creation, exact encrypted Unicode text, record/cancel/send races, AAC and legacy container handling, and silent-mode playback configuration. |
| Expo exports | iOS and Android passed | Hermes JavaScript bundle exports. These checks verify bundling. |
| Production startup | Passed | Ran the root start command's entry point on Windows with a temporary SQLite path. It served the live HTML and `/health` on loopback and responded on a non-loopback IPv4 address. |

**121 automated tests passed** on Node.js 26.13.0, Chromium 158.0.8127.108 and Playwright WebKit 27.2, with zero failures or skips. Run server and core with `npm.cmd test`, full Chromium with `npm.cmd test --prefix client/dev`, WebKit with `BROWSER_ENGINE=webkit` and `npm.cmd run test:refresh --prefix client/dev`, and native with `npm.cmd test --prefix mobile`. The earlier integration snapshot also passed a fresh install on Node 24, Expo Doctor 20/20 and the then-current locked production dependency audits. [Browser commands](../client/README.md) · [Native commands and exports](../mobile/README.md)

The server test suppressed control pongs while keeping the test socket open. Production code terminated it and both live counters reflected the close after **6,030 ms** in the complete local run. Other clients continued WS and POST + SSE traffic around the failure. This was a loopback timing observation. The final phone-side timing includes statistics polling and remains to be measured.

## Physical iPhone 13 verification

The team reported successful physical registration and login, private bidirectional messaging, both main transports, automatic offline synchronization, persistent history, group messaging, symmetric encryption, web/native interoperability, voice recording and playback across clients, silent-mode iPhone playback, the updated native recording controls, direct P2P and server-relay fallback, and live server, throughput and protocol-switching statistics.

On the iPhone 13, one observed network return restored messaging through POST + SSE immediately and promoted back to WebSocket about eight seconds later. In three separate airplane-mode trials before the server heartbeat change, the two-account online count took about 25 seconds to drop from two to one. The new 3-second server control ping passed automated timing checks. Repeat the airplane-mode test on the grading network for both active connections and online users, with the remaining phones still chatting. The timed all-team run and the exact new text-fidelity and selected-feature procedures remain to be rehearsed. [Physical verification](demo-guide.md)

Using the same handset and server for unencrypted private WS messaging, Safari measured 23.9 ms mean and 28.0 ms p95 sender-to-server-ACK RTT. React Native in Expo Go measured 45.8 ms mean and 52.2 ms p95. Each client contributed 20 accepted samples. [Conditions, definition and limits](web-vs-native.md)

## Production WebSocket and POST/SSE

Observed December 9, 2026 on Windows, Node.js v26.13.0. Node probes and the production server share IPv4 loopback and one process. There is no Wi-Fi or AP distance in this setup. Each case starts with a fresh file-backed SQLite database, real registration and its own active connections. Both modes use 256 bytes of plaintext, five warm-ups, 60 measurements per sender and a 4,000 ms deadline. TLS is off. Socket setup and registration are excluded.

| Workload | Mode | Live clients | Mean latency (ms) | p95 (ms) | Recipient deliveries/s | Received/expected |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 private pair | WebSocket | 2 | 2.271 | 3.799 | 431.7 | 60/60 |
| 1 private pair | POST/SSE | 2 | 2.609 | 3.303 | 378.1 | 60/60 |
| 1 encrypted private pair | POST/SSE | 2 | 2.922 | 3.892 | 339.8 | 60/60 |
| 1 encrypted private pair | WebSocket | 2 | 2.040 | 3.208 | 485.2 | 60/60 |
| 4 private pairs | WebSocket | 8 | 13.452 | 24.699 | 296.7 | 240/240 |
| 4 private pairs | POST/SSE | 8 | 22.544 | 54.022 | 176.8 | 240/240 |
| 8 private pairs | POST/SSE | 16 | 25.742 | 41.351 | 308.9 | 480/480 |
| 8 private pairs | WebSocket | 16 | 17.548 | 21.518 | 455.2 | 480/480 |
| 16 private pairs | WebSocket | 32 | 33.556 | 44.400 | 476.1 | 960/960 |
| 16 private pairs | POST/SSE | 32 | 24.324 | 30.392 | 655.8 | 960/960 |
| 32 private pairs | POST/SSE | 64 | 52.591 | 74.351 | 606.9 | 1920/1920 |
| 32 private pairs | WebSocket | 64 | 34.238 | 42.066 | 934.0 | 1920/1920 |
| Direct fanout to 3 | WebSocket | 4 | 3.214 | 4.104 | 914.5 | 180/180 |
| Direct fanout to 3 | POST/SSE | 4 | 4.183 | 5.027 | 680.2 | 180/180 |
| Group fanout to 3 | POST/SSE | 4 | 1.688 | 2.101 | 1740.0 | 180/180 |
| Group fanout to 3 | WebSocket | 4 | 1.214 | 1.435 | 2428.0 | 180/180 |

- **Latency** measures sender submission to unique recipient event observation on one monotonic clock. For encrypted traffic it includes nonce generation, secretbox sealing and recipient verification/decryption with a preprovisioned key. Sender acceptance RTT is recorded separately in JSON.
- **Throughput** divides unique recipient deliveries by measured wall-clock seconds, including any waits or timeouts in the interval. **Success** divides those deliveries observed before the deadline by expected recipients. Sender echoes and server storage ACKs are excluded from recipient results.
- All 8,160 expected events arrived before deadline and all submissions were accepted, giving 100% measured delivery success under this workload. The maximum case had 64 simultaneous connections. Higher concurrency usually increased average latency as submissions shared event-loop and SQLite work, while throughput increased with independent pairs. The 32-client WS/SSE reversal illustrates scheduling and workload variation. These comparisons characterize the measured localhost workload.
- Group fanout used one send to the same three recipients targeted by three separate private sends. Both delivered 180 events in each mode. The group path achieved about 2.7× the WS and 2.6× the POST/SSE delivery rate in this run.
- Plain and encrypted workloads used equal input text sizes. Measured WS encrypted latency was slightly lower and POST/SSE slightly higher in this run. These totals combine processing, storage and transport. Differences at this scale do not isolate cryptographic cost.

```powershell
node tools/benchmark.js --messages 60 --pairs 1,4,8,16,32 --bytes 256 --warmup 5 --group-size 3 --timeout-ms 4000 --encryption
```

[Raw core observations](benchmark-results.json) · [Raw-socket UDP/TCP and direct/relay](variants.md) · [Same-phone web/native comparison](web-vs-native.md)

## Browser WebRTC and relay

The browser regression verifies that a direct DataChannel message reaches its intended peer without appearing in server chat history, and survives a reload on that same endpoint. Its optional timing experiment measures the interval from the Playwright dispatch to the receiving browser displaying a bubble, using one observer clock. Results include browser automation, rendering and local scheduling. The selected final run used six preconnected browser profiles, one initially empty private chat per mode, the same input size, three warm-ups and 50 measured sends. Browser was Chromium 158.0.8127.108 on Windows loopback.

| Mode | Recipient bubbles | Mean (ms) | p95 (ms) |
| --- | ---: | ---: | ---: |
| WebSocket relay | 50/50 | 34.60 | 51.97 |
| WebRTC direct | 50/50 | 34.37 | 45.52 |
| Encrypted WebSocket relay | 50/50 | 37.32 | 47.54 |

A second controlled run also delivered every message and measured 33.94, 35.04 and 36.17 ms mean in the same order. Relay and direct changed relative order between the two runs, so the measurements establish no stable performance advantage. Run with `BROWSER_COMPARE_SAMPLES=50` to enable the browser timing workload. The team reported functional direct delivery and fallback on phones. A controlled physical Wi-Fi timing comparison remains a separate experiment.

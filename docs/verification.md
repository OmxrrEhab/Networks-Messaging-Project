# Verification and measured results

## Automated coverage

| Suite | Result | Evidence scope |
| --- | --- | --- |
| Root networking and variant tests | 27 passed | Real HTTP/WS/SSE and SQLite for the versioned test server with fixture accounts/groups. Includes replay order, revocation, interrupted writes, stream capacity and independent TCP peer processes. |
| Production server and DB tests | 25 passed | Real account/group flows, mixed WS/SSE delivery, duplicate acknowledgements and conflicts, receipts, restart, ciphertext persistence, TLS, origin and session isolation, malformed input, and failure/retry with a deliberately failed database write. |
| Production browser E2E | Passed | Playwright driving multiple isolated Chromium contexts at mobile viewport, using the live server. Covers account, protocol switch, offline recovery, groups, receipts, encryption, direct peer delivery, history and logout. Browser voice uses a simulated microphone. |
| Native transport and crypto | 2 passed | Native adapter runs against the live server with platform storage mocked in Node. Verifies bearer WebSocket, restart/reconnect recovery, retry with same ID, receipts, group creation, and shared browser/native encryption. |
| Native build and configuration | Passed | Expo Doctor 20/20. Android and iOS Hermes bundle exports and Expo fingerprint passed. |
| Clean Windows snapshot | Passed | Fresh root install, all 52 tests, live HTML, invalid PORT rejection, health over loopback and the laptop's Ethernet IPv4. Root packages alone were sufficient. |
| Supply-chain check | Passed | `npm audit --omit=dev` reported zero known vulnerabilities for the locked root, server and native installation at review time. |

Run the root and production server tests together with `npm.cmd test`. For the browser, install with `npm.cmd ci --prefix client/dev`, set `BROWSER_EXECUTABLE` to Chrome or Chromium, then run `npm.cmd test --prefix client/dev`. For native, run `npm.cmd ci --prefix mobile` then `npm.cmd test --prefix mobile`. [Browser tests](../client/README.md) · [Native checks](../mobile/README.md) · [Physical verification](demo-guide.md)

## Physical iPhone 13 verification

A team member verified native application functionality and live server statistics in Expo Go on a physical iPhone 13. Using the same handset and server for private, unencrypted WebSocket messaging, Safari measured 23.9 ms mean and 28.0 ms p95 sender-to-server-ACK RTT. React Native in Expo Go measured 45.8 ms mean and 52.2 ms p95. Each client contributed 20 accepted samples. [Conditions, definition and limits](web-vs-native.md)

The all-team-phone Wi-Fi rehearsal, on-device recovery checks, microphone and codec checks, and certificate trust checks remain separate demo tasks. [Physical verification](demo-guide.md)

## Production WebSocket and POST/SSE

Observed December 9, 2026 on Windows, Node.js v26.13.0. Node probes and the production server share IPv4 loopback and one process. Each case starts with a fresh file-backed SQLite database, real registration and its own active connections. Both modes use 256 bytes of plaintext, five warm-ups, 60 measurements per sender and a 4,000 ms deadline. TLS is off. Socket setup and registration are excluded.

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
- All 8,160 expected events arrived before deadline and all submissions were accepted. The maximum case had 64 simultaneous connections. The isolated 32-client WS/SSE reversal illustrates scheduling and workload variation. A single localhost run cannot establish a universal protocol ranking.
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

A second controlled run also delivered every message and measured 33.94, 35.04 and 36.17 ms mean in the same order. Relay and direct changed relative order between the two runs. The data does not establish a stable performance advantage. Run with `BROWSER_COMPARE_SAMPLES=50` to enable the browser timing workload. A physical Wi-Fi run of this browser topology comparison remains open.

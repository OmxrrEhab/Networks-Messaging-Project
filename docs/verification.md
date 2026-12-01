# Person B test and measurement evidence

## Automated and manual checks

The final automated suite on Windows with Node.js 26.13.0 passed all 13 tests. The tests use actual Node HTTP endpoints, `ws` connections, SSE streams, and SQLite databases. Test identities and group membership are fixtures.

| Check | Evidence |
| --- | --- |
| Start, stop, and isolation after disconnect | All four transport combinations, abrupt WS and SSE closure, continued delivery to surviving sockets, and active-connection counts passed in `test/transport.test.js`. |
| Request handling and session security | Malformed JSON, unsupported operations, invalid IDs and payloads, unknown user, sender spoofing, missing or revoked sessions, wrong browser origin, and same-origin cookies passed. |
| Audience and encryption envelope | Fixture group sends reached the authorized members, including an offline group member on reconnect. An outsider received no entry and could not ACK it. Ciphertext envelope fields matched exactly after transport. |
| Reliability | Concurrent WS and POST retries produced one accepted ID and one mailbox row per account. Conflicting reuse returned 409. Offline history and first ACK timestamps survived a server restart. Paged replay preserved order with live traffic. |
| Storage atomicity | An inserted fanout row failed inside the transaction. The test in `test/mailbox.test.js` confirmed that the message and partial fanout were gone and a retry could succeed. |
| Live metrics | Active WS and SSE count, accepted transmissions, duplicates, event totals, and positive recent transmission rates were checked against fixture traffic. |
| Networking variants | Four tests in `test/variants.test.js` passed, including TCP framing and two separate direct-peer processes sending in both directions. |
| LAN binding | The server bound the laptop's non-loopback IPv4 interface. The same laptop retrieved HTTP 200 from `/health` through that address. |
| TLS startup | The server started with an ephemeral test key and certificate. A loopback client that trusted the certificate received HTTP 200 over HTTPS and a WS `ready` event over authenticated WSS. |
| CLI entry points | The fixture and integrated commands started in separate processes. The fixture session endpoint issued a cookie accepted by history. The integrated CLI loaded a temporary adapter and served its application route and authenticated history. |

Phone-to-laptop reachability, integrated UI deduplication and recovery, production account registration and group membership, endpoint encryption and decryption, and the web/native comparison remain open. Run these checks with the team's clients and accounts before the live demo.

## WebSocket and POST/SSE performance

This observed run used the same Windows host and process for clients and server, IPv4 loopback, in-memory SQLite, fixture accounts, and no TLS. The text payload was 256 bytes. Each sender used five warm-up rounds and 40 measured rounds with a four-second delivery deadline per attempt.

| Workload | Mode | Mean latency (ms) | p95 latency (ms) | Recipient deliveries/s | Delivery success |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 sender–recipient pair | WebSocket | 0.539 | 0.629 | 1,782.484 | 40/40 (100%) |
| 1 sender–recipient pair | POST/SSE | 1.320 | 1.936 | 745.429 | 40/40 (100%) |
| 4 simultaneous pairs | WebSocket | 1.633 | 1.952 | 2,432.265 | 160/160 (100%) |
| 4 simultaneous pairs | POST/SSE | 3.845 | 4.899 | 1,032.641 | 160/160 (100%) |
| 3 separate direct sends per round | WebSocket | 0.929 | 1.018 | 3,042.866 | 120/120 (100%) |
| 3 separate direct sends per round | POST/SSE | 2.058 | 2.563 | 1,280.186 | 120/120 (100%) |
| 1 group send to 3 recipients per round | WebSocket | 0.480 | 0.519 | 6,038.830 | 120/120 (100%) |
| 1 group send to 3 recipients per round | POST/SSE | 0.991 | 1.146 | 2,950.614 | 120/120 (100%) |

- **Latency** measures milliseconds from the sender starting a submission to each intended receiver parsing the unique message event. Both timestamps use the same monotonic clock.
- **Throughput** divides unique recipient deliveries by measured wall-clock seconds. Measurement excludes setup and warm-up.
- **Delivery success** divides unique recipient events observed before the deadline by the expected number. A sender echo or an acceptance receipt does not count as a recipient delivery.

All eight workload and protocol cases delivered 880 of 880 expected events combined, with no failed submissions. The direct and group fanout tests target the same three recipients. Group sends save two message submissions and use one transaction for all recipients. The benchmark also records connection-ready time and mean sender acceptance RTT in the raw JSON. Results depend on the workload, host, and timing. Phone Wi-Fi, browser scheduling, file-backed SQLite, and TLS are outside this run.

```powershell
node tools/benchmark.js --messages 40 --pairs 1,4 --bytes 256 --warmup 5 --group-size 3 --timeout-ms 4000
```

[Machine-readable observations](benchmark-results.json) · [UDP/TCP and peer results](variants.md)

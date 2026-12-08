# Person B test and measurement evidence

## Automated and manual checks

The 2026-12-08 pre-PR review passed all 27 tests on Windows with Node.js 26.13.1 and 24.23.0. The suite uses actual HTTP endpoints, WebSocket connections, SSE streams, and SQLite databases with fixture identities and group membership. The committed baseline passed all 13 of its original tests after `npm.cmd ci` from a clean archive. Four new session-revocation and SSE-stall regressions failed against the baseline as expected and passed against the reviewed files.

| Check | Evidence |
| --- | --- |
| Start, stop, and isolation after disconnect | All four transport combinations, abrupt WS and SSE closure, continued delivery to surviving sockets, and shared connection capacity passed. The SSE stall regression held a write callback open to model a stalled network write. Startup tests verified cleanup after invalid configuration, an occupied port, and an incompatible SQLite schema. IPv6 loopback startup and repeated shutdown also passed. |
| Request handling and session security | Malformed JSON, invalid UTF-8, streamed request size, media type, unknown user, sender spoofing, wrong browser origin, and same-origin cookies passed. Revocation during a directory lookup or an HTTP body read prevented writes, and revoked WS and SSE sessions received no new delivery before the next heartbeat. |
| Audience and encryption envelope | Fixture group sends reached the authorized members, including an offline group member on reconnect. An outsider received no entry and could not ACK it. Ciphertext envelope fields matched exactly after transport. |
| Reliability | Concurrent WS and POST retries produced one accepted ID and one mailbox row per account. Conflicting reuse returned 409. Offline history and first ACK timestamps survived a server restart. Paged replay preserved order with live traffic. |
| Storage atomicity | An inserted fanout row failed inside the transaction. The test in `test/mailbox.test.js` confirmed that the message and partial fanout were gone and a retry could succeed. |
| Live metrics | Active WS and SSE counts, accepted transmissions, duplicates, event totals, and recent rates were checked against fixture traffic. A controlled monotonic clock verified the expiration of rate buckets without changing lifetime totals. |
| Networking variants | Seven variant tests passed, including two separate direct-peer processes, fragmented and oversized frames, malformed and boundary-size UTF-8 frames, and exclusion of late echo replies from benchmark results. |
| LAN binding | A clean fixture process bound `0.0.0.0` on an ephemeral port. The laptop retrieved HTTP 200 from `/health` and both chat assets through its current Wi-Fi IPv4 address. |
| Phone-to-laptop Wi-Fi reachability | On 2026-12-01, Phone 1 and Phone 2 each displayed `{"status":"ok"}` at `http://192.168.1.21:3000/health`. |
| TLS startup | A loopback client explicitly trusted an ephemeral test certificate, received HTTP 200 over HTTPS, and received `ready` and direct and group deliveries over authenticated WSS. Phone trust configuration remains to be tested. |
| CLI entry points | The reviewed files were copied to a clean temporary directory and installed with `npm.cmd ci`. `npm.cmd run demo` served the health, fixture login, and chat routes. `npm.cmd start` loaded a temporary asynchronous adapter that served an application route and authorized history. Fixture routes returned 404 in integrated mode. Both processes closed their listeners through the registered shutdown handler using an in-process signal event. |
| Fixture browser chat | Two separate mobile-sized Chrome contexts loaded `/demo/chat` through the laptop's Wi-Fi IPv4. Invalid login was rejected, WebSocket and POST/SSE exchanged messages in both directions, and two offline messages replayed once in order. The cursor carried over on a transport switch. |

Physical phone messaging and automatic recovery, integrated UI deduplication, production account registration and group membership, endpoint encryption and decryption, and the web/native comparison remain open. Run these checks with the team's clients and accounts before the live demo.

## WebSocket and POST/SSE performance

The 2026-12-08 run used the same Windows host and Node.js 26.13.1 process for clients and server, IPv4 loopback, in-memory SQLite, fixture accounts, and no TLS. The text payload was 256 bytes. Each sender used five warm-up rounds and 60 measured rounds with a four-second delivery deadline per attempt.

| Workload | Mode | Mean latency (ms) | p95 latency (ms) | Recipient deliveries/s | Delivery success |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 sender–recipient pair | WebSocket | 0.729 | 1.138 | 1,330.460 | 60/60 (100%) |
| 1 sender–recipient pair | POST/SSE | 2.566 | 4.145 | 383.854 | 60/60 (100%) |
| 4 simultaneous pairs | WebSocket | 3.385 | 4.684 | 1,175.565 | 240/240 (100%) |
| 4 simultaneous pairs | POST/SSE | 6.505 | 9.363 | 611.351 | 240/240 (100%) |
| 8 simultaneous pairs | WebSocket | 5.113 | 6.849 | 1,559.811 | 480/480 (100%) |
| 8 simultaneous pairs | POST/SSE | 9.725 | 14.316 | 820.148 | 480/480 (100%) |
| 16 simultaneous pairs | WebSocket | 7.578 | 10.663 | 2,107.054 | 960/960 (100%) |
| 16 simultaneous pairs | POST/SSE | 13.127 | 17.136 | 1,215.317 | 960/960 (100%) |
| 32 simultaneous pairs | WebSocket | 16.950 | 23.981 | 1,884.586 | 1,920/1,920 (100%) |
| 32 simultaneous pairs | POST/SSE | 25.098 | 34.416 | 1,272.619 | 1,920/1,920 (100%) |
| 3 separate direct sends per round | WebSocket | 1.121 | 1.664 | 2,527.628 | 180/180 (100%) |
| 3 separate direct sends per round | POST/SSE | 2.057 | 2.777 | 1,331.576 | 180/180 (100%) |
| 1 group send to 3 recipients per round | WebSocket | 0.719 | 1.111 | 4,068.210 | 180/180 (100%) |
| 1 group send to 3 recipients per round | POST/SSE | 0.984 | 1.280 | 2,986.164 | 180/180 (100%) |

- **Latency** measures milliseconds from the sender starting a submission to each intended receiver parsing the unique message event. Both timestamps use the same monotonic clock.
- **Throughput** divides unique recipient deliveries by measured wall-clock seconds. Measurement excludes setup and warm-up.
- **Delivery success** divides unique recipient events observed before the deadline by the expected number. A sender echo or an acceptance receipt does not count as a recipient delivery.

All 14 cases delivered 8,040 of 8,040 expected recipient events, with no failed submissions. The largest case used 32 concurrent senders and 64 connections. The direct and group fanout tests target the same three recipients. Group sends save two message submissions and use one transaction for all recipients. The benchmark also records connection-ready time and mean sender acceptance RTT in the raw JSON. Late acceptance or delivery observations are excluded even if the timer callback is delayed. Phone Wi-Fi, browser scheduling, file-backed SQLite, and TLS are outside this run.

```powershell
node tools/benchmark.js --messages 60 --pairs 1,4,8,16,32 --bytes 256 --warmup 5 --group-size 3 --timeout-ms 4000
```

[Machine-readable observations](benchmark-results.json) · [UDP/TCP and peer results](variants.md)

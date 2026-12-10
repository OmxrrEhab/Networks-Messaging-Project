# UDP/TCP and direct peer experiments

The socket experiments use Node's built-in networking APIs and need only one laptop for loopback. Production WebRTC uses the browser UI and the running chat server for signaling. The following console peer path works independently of the chat application.

## Console direct peer chat

In separate terminals:

```powershell
node tools/variants/peer.js listen 127.0.0.1 4200 127.0.0.1
node tools/variants/peer.js connect 127.0.0.1 4200
```

Enter text on both peers. Each endpoint sends and receives on the same direct TCP stream. The listener has one allowed peer IPv4 address. Messages use UTF-8 and LF framing, with a 4,096-byte limit. Ctrl+C ends the session. For two computers use the listener's LAN IP as the bind and connect address, and the connecting computer's LAN IP as the listener's allowed peer. Open the selected port on the listener on the team LAN. The console peer path sends cleartext and keeps no server history.

## Controlled loopback comparison

```powershell
npm.cmd run benchmark:udp-tcp -- 500 256
npm.cmd run benchmark:p2p -- 500 256
node --test test/variants.test.js
```

TCP uses a line delimiter for each payload. UDP retains datagram boundaries. TCP has Nagle disabled. The direct path has one persistent TCP stream. The relayed path has an extra stream and forwarding server in the same Node process. Both paths use the same echo endpoint. The full chat server comparison uses `tools/benchmark.js`.

Observed December 9, 2026, Windows, Node.js v26.13.0, IPv4 loopback, 256 application bytes, 500 measured and ten warm-up round trips per mode, one outstanding request, 250 ms measured deadline. All latency statistics use the sender's monotonic clock. Delivered replies/s includes the measured wall-clock time. p95 uses nearest rank.

| Variant | Replies | Mean RTT (ms) | p95 RTT (ms) | Replies/s |
| --- | ---: | ---: | ---: | ---: |
| TCP | 500/500 | 0.0724 | 0.1258 | 12,498 |
| UDP | 500/500 | 0.0532 | 0.0690 | 17,687 |
| Direct TCP peers | 500/500 | 0.0701 | 0.0982 | 12,882 |
| Relayed TCP peers | 500/500 | 0.0900 | 0.1085 | 10,659 |

UDP had the lower mean in this serialized loopback run. The direct TCP path was faster than the extra local relay hop in the corresponding echo run. The 500/500 observations describe this workload. Direct versus relayed TCP isolates topology and forwarding. WebRTC adds its own handshake, SCTP and DTLS, so it has separate browser evidence.

The two-process burst tool exercised 50 paced 256-byte sends per mode and a 500-message burst on the same host. Both returned every paced echo. The burst returned 500 TCP echoes and 459 UDP echoes before their deadline. Use the same options on two team computers to measure the demo LAN. [LAN tool and methodology](../server/bench/README.md) · [Production WS/SSE and browser measurements](verification.md)

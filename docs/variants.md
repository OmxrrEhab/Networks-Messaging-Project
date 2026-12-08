# UDP/TCP and direct peer comparisons

These experiments use Node's built-in networking APIs. They run as separate processes from the course messaging server and need no service adapters, dependencies, or accounts.

## Demonstrate direct peer chat

Start a peer in one terminal. It listens for a single connection from the specified address.

```powershell
node tools/variants/peer.js listen 127.0.0.1 4200 127.0.0.1
```

Start a second peer in another terminal.

```powershell
node tools/variants/peer.js connect 127.0.0.1 4200
```

Type a message and press Enter in each terminal. Both peers send and receive on the same direct TCP connection. The first peer establishes the listening socket and stops accepting new connections once the two peers are connected. Each newline-delimited UTF-8 message is limited to 4,096 bytes. Press Ctrl+C to exit.

For a two-machine demo, run the same commands on the two machines. Replace the listener's first address with its LAN IPv4 address and its last address with the connecting peer's LAN IPv4 address. Pass the listener's LAN address to the connecting peer. Use a trusted local network and make the selected TCP port reachable. This standalone console prototype uses an address allowlist, has no account or history integration, and sends message bodies in cleartext. The primary application handles user sessions, chat history, and mobile access.

For a native peer adapter, open one IPv4 TCP stream directly to the listening peer. Write UTF-8 messages of 1 to 4,096 bytes followed by a single LF byte. Both endpoints use the same framing. Buffer partial reads until LF and process each complete frame separately. Closing either peer ends the session.

## Run the comparisons

```powershell
node tools/variants/compare.js udp-tcp 500 256
node tools/variants/compare.js p2p-relay 500 256
node --test test/variants.test.js
```

- **UDP/TCP.** One sender and one echo endpoint exchange the same payload over a UDP socket or an established TCP stream. UDP retains the datagram boundary. TCP uses a newline frame delimiter and disables Nagle's algorithm on both ends.
- **Direct/relay.** Both sides use the same TCP framing and echo endpoint. The direct path uses one persistent TCP stream between peers. The relay path uses two streams and a forwarding listener in the same Node process. It isolates the cost of an extra local TCP hop and forwarding from the work done by the full messaging application.
- **Workload.** IPv4 loopback, equal application payload bytes, fixed message count, ten warmup round trips per variant, one outstanding round trip, and a 250 ms application deadline. Test sockets open before the measured phase. The sender counts a reply only when the payload matches and its observed elapsed time is within the deadline.
- **Metrics.** Mean and p95 round-trip time use the sender's monotonic clock and include successful rounds. The p95 is the nearest-rank sample at the 95th percentile. Delivered round trips per second divides successful replies by elapsed measured time, including any timeouts. Delivery percentage divides successful replies by attempts. These rates describe a serialized echo workload. Repeat test runs to account for normal scheduling variation.

## One observed loopback run

2026-12-08 on Windows with Node.js v26.13.1. Each variant attempted 500 round trips with 256-byte application payloads. The test exercises local sockets and process scheduling. Physical Wi-Fi results depend on the devices, access point, and workload.

| Variant | Replies | Mean RTT (ms) | p95 RTT (ms) | Replies/s |
| --- | ---: | ---: | ---: | ---: |
| TCP | 500/500 | 0.0978 | 0.1862 | 9,369 |
| UDP | 500/500 | 0.0674 | 0.1292 | 13,996 |
| Direct TCP peers | 500/500 | 0.0944 | 0.1608 | 9,729 |
| Relayed TCP peers | 500/500 | 0.1278 | 0.2323 | 7,549 |

In these runs the datagram echo had lower mean RTT than TCP stream echo, and an extra relay hop raised mean RTT. Every reply arrived within the application deadline in this loopback run. UDP has no built-in delivery acknowledgement or retransmission. The matching echo here is an application-level response.

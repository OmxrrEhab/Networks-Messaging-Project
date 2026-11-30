# UDP vs TCP performance (advanced option)

`udp-tcp.js` compares the two transport protocols for **chat-sized messages** on our LAN.
Browsers can't open raw UDP or TCP sockets, so this is a small Node.js tool that runs between
two computers (or one computer talking to itself, for a quick check).

## Run it

```bash
# computer A (e.g. the laptop running the chat server)
cd server && node bench/udp-tcp.js server            # TCP + UDP echo on port 5050

# computer B, same Wi-Fi
cd server && node bench/udp-tcp.js client <A's IP> --csv results.csv
```

Options: `--count 500` ping-pong messages, `--interval 10` ms between them, `--size 256` bytes per
message, `--burst 5000` messages in the burst test, `--nagle` to leave Nagle's algorithm on for TCP,
`--port 5050`. Allow Node through the Windows firewall on computer A (both TCP and UDP).

## What it measures

| Test | How | Why it matters for chat |
|---|---|---|
| Connection setup | time for `connect()` (TCP 3-way handshake). UDP has none | first message after a reconnect |
| Ping-pong RTT | one message every `--interval` ms, echoed back: avg / p50 / p95 / max | how "instant" a message feels |
| Jitter | mean change between consecutive RTTs | smoothness |
| Loss | echoes missing after 1 s | TCP retransmits; UDP just drops |
| Burst | `--burst` messages back-to-back: msg/s, loss, out-of-order | many messages at once (e.g. a sync) |

Every message carries a sequence number. Send times stay on the client, so the two computers'
clocks never need to agree. TCP messages get a 4-byte length prefix because TCP is a byte stream
with no message boundaries. UDP datagrams keep their boundaries by themselves.

## How to read the results

- **Latency**: on a quiet LAN both are close. UDP saves the handshake and has no head-of-line
  blocking, but each message is tiny, so the difference is a fraction of a millisecond.
- **Reliability**: in the burst test UDP typically **loses many messages**. It has no flow control,
  so when the sender is faster than the receiver's socket buffer, datagrams are dropped silently.
  TCP loses **none**: it slows the sender down (flow + congestion control) and retransmits.
  (Example: a localhost run on Windows with 3000 burst messages lost about 90% over UDP and 0% over TCP.
  Measure your own Wi-Fi for the report; it will differ.)
- **Order**: TCP always delivers in order. UDP can reorder, especially over Wi-Fi.
- **Conclusion for our app**: a chat message must arrive exactly once and in order. Over UDP we
  would have to rebuild acks, retransmission, ordering and flow control ourselves (basically
  re-inventing TCP). That's why our two application protocols (WebSocket, HTTP + SSE) run on TCP.
  Our P2P feature uses WebRTC, which runs on UDP but adds SCTP on top to get reliability and order back.

Use `--csv` to export every RTT sample and plot TCP vs UDP (histogram or CDF) in the report.

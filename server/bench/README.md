# TCP and UDP on two computers

Run the echo endpoint on computer A, then the client on computer B. Use the same team-controlled LAN and allow both TCP and UDP inbound on the chosen port. Stop the echo endpoint after the experiment.

```powershell
# Computer A, from the repo root
node server/bench/udp-tcp.js server --port 5050
# Computer B, from the repo root. Replace the example IP.
node server/bench/udp-tcp.js client 192.168.1.10 --port 5050 --count 500 --interval 10 --size 256 --burst 5000 --csv results.csv
```

For loopback, add `--bind 127.0.0.1` to the server and use that address on the client. Default server bind is `0.0.0.0`. The default comparison disables Nagle on TCP. Use `--nagle` when explicitly testing batching behavior.

| Metric | Definition |
| --- | --- |
| Connection setup | Client's TCP connect duration, including local scheduling. UDP has no protocol handshake. |
| RTT and jitter | Monotonic sender clock until a matching unique echo. Report mean, nearest-rank p50/p95, max and mean absolute difference between adjacent observed RTTs. |
| Loss | Expected echoes without a unique reply within 1 second of that send. |
| Burst | Matched payloads in batches up to 256 pending writes. Unique delivered echoes divided by elapsed time through the final reply or the last send's deadline. Out-of-order replies are counted by sequence. |
| Mbit/s | Delivered application payload rate in both directions. Headers and retransmissions are outside this metric. |

Each TCP message has a 4-byte length prefix. UDP retains each datagram's boundary. Both send the same application payload. The comparison records the deadline and offered workload. Repeat with a stable AP, the same endpoints and nearby competing traffic documented.

In a two-process loopback check on December 9, 2026, 50 paced 256-byte messages returned in each mode. The 500-message burst observed 500 TCP and 459 UDP echoes within the deadline. This run measures behavior on the Windows host and does not predict packet loss over physical Wi-Fi. [Controlled socket measurements](../../docs/variants.md)

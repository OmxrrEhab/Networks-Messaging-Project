# Web and native comparison

Both clients use the same production server, accounts, chat data and WebSocket message frames for the matched scenario. The browser renders HTML/CSS and stores its queue in browser storage. The React Native app renders native components, uses AsyncStorage for its outbox and SecureStore for sessions and conversation secrets and runs via an Expo-compatible native runtime. The web interface also offers POST + SSE and direct WebRTC chat. [Browser](../client/README.md) · [Native](../mobile/README.md)

## Matched physical run

Use one phone for both test senders, the same recipient device, server, Wi-Fi band, AP distance, private conversation and plain WebSocket payload. Keep both clients foregrounded while measuring. Record model, OS, browser, native runtime/build, transport, TLS setting, elapsed time and any interruption.

1. Sign in to the same test account on both senders and choose the same private chat. Keep the recipient account open on a second device. Use browser WebSocket with peer mode off.
2. Use the same 256-byte ASCII body in each client. Warm up with five sends before the measured blocks.
3. Clear performance stats. Send three blocks of 20 messages per client, alternating which app starts each block. Wait for each storage acknowledgement before the next send. Record missing or failed acknowledgements and any retries separately. Export the browser and native CSV files.
4. Filter each file to private, unencrypted WebSocket RTT rows. Use the same statistic definitions for both files. Mean RTT is the arithmetic average in milliseconds. p95 is the sample at rank `ceil(0.95 × count)` after sorting. Report the sample and attempted counts beside the statistics.
5. For startup, use a saved session and take at least ten launches per client. Label the browser's navigation-to-chat-list time and native JS-start-to-chat-list time separately. Downloading web assets and any earlier native runtime boot are different parts of startup.

The shared RTT clock is local to the sending client. Send-to-accept RTT ends after the server's acknowledgement. Recipient delivery has a separate boundary. The [main benchmark](verification.md) measures the latter on a controlled common clock.

| Metric | Web | Native |
| --- | --- | --- |
| Matched private WS RTT mean and p95 | Physical test pending | Physical test pending |
| Startup mean and p95 | Physical test pending | Physical test pending |
| Deployment | Browse to laptop URL | Install compatible Expo runtime or native build, load bundle and enter laptop URL |
| UI/API verification | See verification evidence | See verification evidence |

Observed performance may vary with JS scheduling, rendering, network contention, cache state and acknowledgement handling. The comparison should describe observed differences on the chosen phone. The handout's required additional-functionality comparison is covered separately by measured group fanout, UDP/TCP and direct/relayed socket experiments.

To measure Wi-Fi proximity, repeat the same block near the access point and at a marked farther position. Keep server location, phone, access point, payload and transport fixed. Record the distances and the exact delivery and RTT sample counts for both positions.

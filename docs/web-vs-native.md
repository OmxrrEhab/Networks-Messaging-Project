# Web and native comparison

## Physical iPhone 13 results

A team member tested both clients on the same physical iPhone 13 against the same messaging server. Both used WebSocket for private messaging with message encryption disabled. The web client ran in Safari. The React Native client ran in Expo Go. Native application functionality and live server statistics were also verified on the same handset.

| Client | Accepted RTT samples | Mean RTT (ms) | p95 RTT (ms) |
| --- | ---: | ---: | ---: |
| Web · Safari | 20 | 23.9 | 28.0 |
| Native · React Native in Expo Go | 20 | 45.8 | 52.2 |

In this run, Safari's mean RTT was 21.9 ms lower. Relative to the native mean, the reduction was approximately **47.8%**, calculated as `(45.8 − 23.9) / 45.8 × 100`. The figures are the tester's reported summary statistics.

## Measurement and limits

- Each client measures elapsed milliseconds on its own monotonic clock from the first WebSocket dispatch through receipt and processing of the server's storage acknowledgement. The samples cover successful first sends with a nonduplicate acceptance. The interval includes transport, server persistence and client-side acknowledgement handling. Outbox waiting, recipient delivery, read receipts and startup are outside the interval.
- The mean is the arithmetic average. Both clients calculate the empirical p95 by nearest rank, which is the 19th value in the sorted set of 20. The browser rounds each recorded RTT to 0.1 ms. The native client retains the elapsed value before display formatting. [Browser metrics](../client/js/metrics.js) · [Native metrics](../mobile/src/metrics.js)
- Each client contributed 20 reported samples on one handset. Per-message readings, total attempted sends, payload size, run order, warm-ups, software versions, TLS setting and Wi-Fi details were unreported. The observed difference reflects the full measured setup, including both client environments.
- Expo Go runs the React Native app in a development host. The native figures apply to that configuration. A standalone release build, other devices, and startup performance would require separate measurements. [Expo development builds FAQ](https://docs.expo.dev/develop/development-builds/faq/)

The production loopback benchmark reports sender-to-recipient latency under controlled host workloads. See its separate measurement definition and results. [Verification and measured results](verification.md)

The browser renders HTML and CSS and stores its queue in browser storage. The React Native app renders platform components, stores its outbox in AsyncStorage and uses SecureStore for sessions and conversation secrets. Both use the same production WebSocket message frames. [Browser](../client/README.md) · [Native](../mobile/README.md)

## Repeat the comparison

1. Use one phone, the same server and recipient, and the same private conversation for both clients. Select web WebSocket with peer mode off, disable message encryption and keep both clients foregrounded during their measured sends.
2. For a repeat with a fixed workload, use identical 256-byte ASCII payloads and five warm-up sends per app. Keep network settings and TLS mode identical. Record the OS, Safari and Expo versions, AP distance, send order and interruptions.
3. Clear performance stats. Send three matched blocks of 20 messages per client, alternating which client goes first. Wait for the storage acknowledgement before sending again. Record missed acknowledgements and retries, then export the browser and native CSV data.
4. Filter to private, unencrypted WebSocket RTT samples. Report the attempted and measured counts, mean and p95. Measure startup in a separate experiment and label browser navigation-to-chat-list and native JS-start-to-chat-list separately.

To examine Wi-Fi proximity, repeat the same block at marked near and far positions with the same server location, phone, access point, payload and transport. Record the distances and the delivery and RTT sample counts at each position.

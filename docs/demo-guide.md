# Five-minute demo and physical-device rehearsal

Use the grading laptop, its charger, three team phones, and a shared Wi-Fi network or a pretested hotspot. Install Node.js 24+, the locked root packages, and the native application's locked packages. Install the matching Expo runtime or a native build ahead of the appointment. Have the three-page [design report](design-report.pdf) printed and the GitHub link available.

## Before the assessment

1. Verify the 10-minute appointment with the assigned TA in the authorized teaching slot. Confirm the approved team roster and attendance.
2. Join the laptop and phones to the demo network. Use `ipconfig` to find the laptop's IPv4 address. Set `HOST=0.0.0.0` and use ports 3000/3443 unless the demo machine requires others. Allow the configured TCP ports on the private network.
3. Run `npm.cmd ci` and `npm.cmd start` from the repo root. SQLite initializes automatically. Use a separate rehearsal DB via `DB_FILE` if you want clean demo data while preserving existing history.
4. Open `http://<laptop-ip>:3000/health` on all phones. Verify HTTPS trust if demonstrating microphone use or if a browser requires a secure context for its features.
5. Prepare three accounts, two private conversations and one group with all three accounts. Keep the browser sessions open with WS on phone A and POST/SSE on phone B. Open native WS on phone C. Keep any second session for history or direct peer verification ready.
6. Prepare a shared secret offline for the encrypted conversation. Preload the actual comparison tables and have two separate terminals ready for the direct TCP peer fallback. Start freshly timed benchmarks before the appointment if you need updated results.
7. Practice the full sequence with a stopwatch. Give the TA the printed report before the demo.

## Live sequence

| Time | Action | Expected observation |
| --- | --- | --- |
| 0:00–0:40 | Show all phones connected. Register or sign in. Send from browser A via WS and reply from browser B via POST/SSE. Show the different chat logs. | Messages appear in each direction without refresh. Stats show concurrent connections. |
| 0:40–1:25 | Take B offline. A sends two numbered messages. B composes one reply while offline and reconnects. A and C exchange while B is disconnected. | B shows each missing message once in order and clears the queued reply when accepted. A and C continue throughout. |
| 1:25–2:10 | Send in the group and show A, B, and C receiving it. Open the same account's history on an independent browser session or the native app. | All group members have the group log. The same account retrieves the earlier server-stored history. |
| 2:10–3:00 | Lock a chat with a shared secret. Send a recognizable phrase while the receiver has no key. Show ciphertext in the authenticated history response. Enter the secret at the receiver. | The receiver sees a locked message and then the decrypted phrase. The history response contains ciphertext plus nonce. |
| 3:00–3:50 | Open native WS and web WS in the same conversation. Then enable peer mode on both browser phones and send after the direct indicator appears. | Web and native exchange with the shared server. A direct WebRTC send reaches the peer through the data channel. |
| 3:50–4:35 | Show live counters and the measured WS/POST+SSE, UDP/TCP, and direct/relayed results. Briefly state units, workload, and run environment. | The report includes three metrics, observed deliveries, and the measured comparison conditions. |
| 4:35–5:00 | Use remaining time for a receipt, voice note on trusted HTTPS, or one follow-up demonstration. | Explain each tick and identify the path for the chosen message. |

## Physical verification log

Record the date, laptop interface, demo Wi-Fi/access point, phone model and OS, browser and Expo version, and outcome. Repeat these checks with the actual team devices.

| Check | What to record |
| --- | --- |
| All phones and both transports | Health response, authenticated connections, mixed WS/SSE send and receive, app protocol status |
| Transport interruption | Which phone went offline, IDs of numbered messages, recovery order, queue remaining, duplicate count |
| Restart | Stop and restart with the same DB, record recovered sessions/history and the next new send |
| Authorization and groups | Three-member group delivery. Verify the group appears only for its members using an independent fourth rehearsal identity if available. |
| E2E interoperability | Recipient lock before key entry, cleartext after correct key, ciphertext seen in server history, direct and group interop across clients |
| P2P | Direct indicator and recipient receipt. Check the message stays visible on the endpoints and is absent from server history after a successful direct send. |
| Web versus native | Run the matched private WebSocket test, export both CSVs and record exact sample counts. [Measurement procedure](web-vs-native.md) |
| UDP versus TCP | Run the LAN echo pair on two team computers if available. Record command lines plus RTT, delivery and rate. [LAN benchmark](../server/bench/README.md) |

## Recovery during the demo

- If phones cannot reach the laptop, check `/health`, the LAN address, the inbound private-network firewall rule and client isolation. Switch to the pretested hotspot if needed. Use separate browser profiles on the laptop to show the app while diagnosing phone access.
- If HTTPS trust fails, use plain HTTP with demo accounts for core chat on the isolated network. Demonstrate voice on a secure localhost browser or use the existing audio playback example.
- If Expo cannot load, confirm SDK compatibility and that the dev server and chat ports are both reachable. Show the compiled app and recorded matched results if available. Explain which physical checks remain.
- If WebRTC cannot establish a direct link, show the two-process direct TCP chat. Start the listener and connector from [the variants guide](variants.md). A relayed chat message alone does not demonstrate direct delivery.
- If a live benchmark would exceed the slot, show the saved measured results. Keep the experimental setup and raw results open to answer the TA's questions.

# Five-minute V1 grading demo

Keep the [V1 rubric](project-evaluation-v1.pdf), [three-page design PDF](design-report.pdf), and [GitHub link](https://github.com/OmxrrEhab/Networks-Messaging-Project/tree/final-integration) ready on the grading laptop. The proposed graded extras are registration and persistent storage and group chat. Confirm that choice with the team before evaluation. Each member should be ready to locate their code and answer one-minute oral questions. [Oral defense guide](study-guide.md)

## Prepare before the appointment

1. Confirm the TA, approved three-person roster and the ten-minute slot. Bring the charged grading laptop and all three actual team phones. Set each phone's auto-lock to a long interval, such as ten minutes, and keep the chat app visible during the timed tests.
2. Use the exact Wi-Fi or hotspot tested in rehearsal. Confirm the phones can reach the laptop on the LAN and disable client isolation on a hotspot you control if it prevents connectivity. Run `ipconfig` on Windows for the laptop LAN address. Permit the configured server ports on the private network. Check `/health` from all three phones.
3. Use Node.js 24 or newer and run `npm.cmd ci` and `npm.cmd start` in the repository root. Copy `.env.example` to `.env` if no local environment file exists. Keep `HOST=0.0.0.0` for LAN access. Record the DB path and restart with the same value. Rehearsal may use a separate `DB_FILE` to protect existing history.
4. Use three distinct accounts. Put A on browser WebSocket, B on native WebSocket in Expo Go and C on explicitly selected browser HTTP POST + SSE. Using the native WS-only adapter on B gives the TA an independent WS reconnect path. Confirm that path in rehearsal and keep browser WS ready on B if the grading setup calls for it. Preopen each private pair A–B, B–C and C–A and disable direct P2P for the grading messages. Prepare a fresh username/password and group name. Keep the new group picker reachable for live creation.
5. On the laptop, open web Settings and keep **Open connections**, **Online users**, and **Delivery events per second (last 60 s)** visible. If the laptop stats tab signs in as A, three phone streams plus that tab should give four streams and three unique accounts. Expect counts to change with an extra session. Keep a separate laptop browser profile ready to join and later log in as the new account.
6. Preload the message sample below in a clipboard or local note. Keep the stop/start command ready, and preopen the PDF, benchmark table and relevant files in an editor. Verify Expo Go can open the project with a compatible runtime and reach the same server. Reload the latest native bundle before starting. All mandatory protocol checks can also be demonstrated using the browser protocol selector and explained against the independently exercised transport mode.
7. Rehearse with a stopwatch, including the server restart. Note the browser's 2-second stats polling when timing the stream count drop. Confirm both protocol modes can send, receive and recover independently. Use the phone models, network and app versions that will be present during grading. The soft-copy PDF and README must be in the repository. A printout is optional under V1.

### Clipboard payload

Copy the entire block as one message. The third line includes an actual tab between `tab` and `here`. The backslash sequences on line two are typed characters. The block itself has three actual lines.

```text
مرحبا يا فريق 🌍 "double" 'single' {x} | C:\chat\demo
literal \n and \t
actual tab	here
```

For the numbered sequence, send each text as its own message. Send `1 online`, `2 online`, `3 online` while all phones are up, then `4 offline`, `5 offline`, `6 offline` while B is offline. Use `G1`, `G2` and `G3` in the group.

## Run during grading

Keep the server running through the networking tests. The timings are rehearsal targets. The TA may change the order, supply their own special-character payload, or choose one protocol for a complete live run and ask for an oral comparison of the other.

| Time | Team action | Evidence to show |
| --- | --- | --- |
| **0:00–0:25** | A, B and C show their chats and protocol labels. Point to laptop metrics. Close and reopen C's browser tab. | All three phones are represented in open connections. C goes away and returns. Distinct online users follows distinct connected accounts. |
| **0:25–1:05** | Send A→B→C→A, then send the clipboard sample and numbers 1–3 A→B, with B replying. A opens C’s chat; C verifies the A–B messages are absent. | Bidirectional delivery, cleanly isolated logs, exact string content, separate messages and live change in the rate counter. |
| **1:05–1:25** | Leave A idle. B and C exchange messages while a laptop profile joins. Call “send” for B and C together. | The joining and silent clients do not block traffic. Both simultaneous bodies arrive intact and the laptop adds a stream. |
| **1:25–2:10** | B uses airplane mode with A–B open. A sends numbers 4–6 to B, and A and C continue their own conversation. Watch the laptop stats, then restore only B's network. | The WS stream and separate online user for B drop within about ten seconds. A and C keep exchanging messages. B receives 4–6 automatically and its complete sequence contains no gaps or repeats. In the browser variant, the status can show SSE recovery followed by WS promotion. |
| **2:10–2:30** | If the TA asks to demo both modes, briefly take C offline while HTTP POST + SSE remains selected. A sends to C and C replies after reconnect. Otherwise use this time for the protocol comparison. | POST returns an HTTP ACK, SSE supplies recipient events, and WebSocket uses one full-duplex socket with ACK and push frames. The exact timed count-drop criterion above used a WebSocket endpoint. |
| **2:30–3:20** | A creates the group with B and C and sends G1. B goes into airplane mode; A sends G2 and G3 and B reconnects. Open the A–B private log. | Three members see G1, B gets G2 and G3 once, and group messages stay out of the private chat. |
| **3:20–4:30** | C registers the prepared fresh account and exchanges two test messages with A. C logs out, tries the wrong password, then signs in. Use the separate laptop profile to sign in as C's new account and open the same chat. Point to the scrypt implementation. | Registration, wrong-password rejection, correct login, full history on a second device, and salted hashes. |
| **4:30–4:55** | Restart the server using the same DB path. Wait for the apps to reconnect. Open the new account's history if needed. | Both previously accepted messages remain. The server accepts a new message after restart. |
| **4:55–5:00** | Point to the three metric columns and the two selected feature descriptions in the PDF. | PDF and repository are already open for the next part of evaluation. |

If time is tight, combine the circle, protocol exchange and isolation checks using the same private conversations. Practice the restart before grading so you know how long the exact machine and network take. Keep the two-transport oral comparison and saved benchmark results open.

## Record during rehearsal

| Check | Evidence to capture |
| --- | --- |
| Team network and startup | Date, laptop interface, AP/hotspot, browser and phone versions, authenticated stream counts, and which profiles share an account. |
| Exact V1 private scenarios | Received sample including literal escapes, actual lines and tab; numbers 1–6 once each; A–C continues through B's outage; another chat stays isolated. |
| WebSocket cleanup | With Settings visible on the laptop, enable airplane mode on a WebSocket phone on a separate account. Record elapsed seconds until its active WebSocket, total streams and online-user counts fall. Repeat three times and check the other clients stay live. If the same account has a second device, only the stream count should fall. |
| POST + SSE and automatic fallback | Rehearse C's explicitly selected SSE recovery with sends and receives. On iPhone Safari, reproduce Wi-Fi recovery, check queued/missed messages, and log SSE and WebSocket recovery times if fallback occurs. A successful prior iPhone 13 run showed immediate SSE return and WebSocket promotion about eight seconds later. |
| Simultaneous and joining clients | Confirm B/C can exchange messages with A idle, while a separate browser joins, and when two sends happen together. |
| Selected extras | Fresh account with wrong-password check, second-device history, restart with same DB, and group fanout/offline replay/private isolation. |
| Optional feature readiness | Test HTTPS trust and microphone permissions on actual devices when audio is needed. Know the verified native recording controls and silent-mode playback. Have direct P2P proof and the matched physical web/native results available if asked. |

For a secure browser microphone, use an HTTPS endpoint the phone trusts with a matching host, or demonstrate on the already-tested device and setup. Leave measurements and the evaluation script scoped to the grading LAN. The published controlled throughput/recipient-latency runs use loopback. [Measured results](verification.md) · [Physical web/native RTT](web-vs-native.md)

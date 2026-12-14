# CSEN 503 final integration and grading readiness

## Executive summary

The browser and native clients, production server, two central chat protocols, and six feature implementations are integrated. The V1 audit covers 34 available marks. Registration with persistent storage and group chat are the two proposed graded features, subject to team confirmation. Automated verification passed 121 tests and both native JavaScript bundle exports. The remaining graded evidence is the physical 10-second socket check, the exact all-phone rehearsal, the oral defense and publishing the approved revision. [V1 grading sheet](project-evaluation-v1.pdf) · [Detailed requirements matrix](requirements.md)

## Confirmed issues and fixes

| Issue | Verified cause and change |
| --- | --- |
| The iPhone's online-user count took roughly 25 seconds to fall from two to one in three tests before this change. | The server sent a WebSocket control ping every 15 seconds and acted on a missing pong on the next tick. The worst case approached 30 seconds. It now runs that check every 3 seconds. A silent socket normally takes up to about 6 seconds to reach the next missed-pong check. Its real close callback removes it from the connection and presence maps. |
| Stream counts and distinct online-user counts can differ. | A connection belongs to both an account and a session. One account can have several streams. The close callback removes the exact closed stream and removes the online account only when its last stream closes. Browser Settings polls every 2 seconds and native Performance about every 3 seconds after a response. The automation exercises both counts. |
| A silent SSE connection has no WebSocket-style pong. | SSE keeps its independent 15-second comment and stalled-write check and closes on transport closure, error or blocked writes. A successful local write does not establish that the remote phone received it. Its silent-radio timeout depends on TCP and write progress. Use a WebSocket phone for the V1 airplane-mode stopwatch check. |
| Browser and native text sends stripped leading and trailing whitespace. | Both clients used the trimmed text as the payload before queuing. They now use trimming only to reject blank messages. Text with Arabic, Unicode, quotes, braces, pipes, backslashes, literal `\n`/`\t`, actual line breaks and tabs survives queueing, transport and storage. The new regression failed before the fix. |
| Prior submission materials described the V0 procedures or older evidence. | Updated the matrix, demo, defense, setup, wire contract, evidence and report. The three-page PDF now explains each wire protocol, the two proposed graded features and their limits, and the three primary metrics in a results table. V1 requires the README and PDF in the repository. |

The server heartbeat is independent of the browser's 10-second handshake deadline. The existing browser authenticated probe, two-failure SSE fallback, verified WebSocket promotion, outbox, replay and deduplication continue to operate. Native voice capture, encrypted sends, history and WebRTC routing remain integrated. No schema change or test writes to the existing database were required by this pass. [Protocol contract](../client/API-CONTRACT.md)

## Automated and physical evidence

| Verification | Result and boundary |
| --- | --- |
| `npm.cmd test` | **56 passed.** Server, accounts, persistence, networking fixture and variants. The full run saw the silent WebSocket close and metrics cleanup after **6,030 ms** on loopback. WS and SSE survivors exchanged messages. The second cleanup test exercised abrupt WS and SSE closure and the case of one account with multiple live streams. |
| `npm.cmd test --prefix client/dev` with Chromium | **30 passed.** Includes production mixed-protocol delivery, exact text under concurrent sends, joining and idle clients, three-member offline group replay, persisted history, reconnect, fallback/promotion, voice and P2P. |
| `npm.cmd run test:refresh --prefix client/dev` with `BROWSER_ENGINE=webkit` | **23 passed.** All WebKit-targeted tests, including iPhone and desktop profiles. |
| `npm.cmd test --prefix mobile` | **12 passed.** Includes encrypted exact-text send, persistent outbox, voice capture/send/cancel races and silent-mode audio setup. |
| Expo `export` on Android and iOS | **Both passed.** Metro produced Hermes JavaScript bundles. |
| Root production startup | **Passed.** The root entry command served the app and health endpoint over loopback and laptop IPv4 with a temporary SQLite file. The server suite also verified HTTPS startup and retained history after restart. |

**121 passing tests, zero skips or failures.** Node.js 26.13.0, Chromium 158.0.8127.108 and Playwright WebKit 27.2 on Windows. Automated phone profiles are browser test configurations. [Verification commands and evidence](verification.md)

The team reported physical success for registration and login, private bidirectional messaging, both protocols, automatic offline synchronization, persistent history, group messaging, symmetric encryption, web/native interoperability, cross-platform voice recording and playback, silent-mode iPhone playback, the new native recording controls, direct P2P and relay fallback, and live server, throughput and protocol-switching statistics. In the reported iPhone 13 network recovery trial, SSE resumed immediately and WebSocket promotion followed about eight seconds later. These reports precede the new server heartbeat and text changes. [Verification record](verification.md)

The existing benchmark evidence is retained. Across 16 Windows loopback workloads, 8,160/8,160 intended deliveries arrived by deadline, with up to 64 live clients. On the physical iPhone 13, Safari mean/p95 storage-ACK RTT was 23.9/28.0 ms and Expo Go was 45.8/52.2 ms, with 20 accepted unencrypted private WS samples per client. The PDF uses the benchmark's sender-to-recipient latency, recipient deliveries per second and success by deadline as the three primary metrics. Physical handset RTT uses the sender-to-storage-ACK boundary. No new benchmark was needed to fill the V1 criteria. [All workloads and measurements](verification.md) · [Handset comparison](web-vs-native.md) · [TCP/UDP and P2P experiments](variants.md)

## Criterion-by-criterion V1 readiness

Marks below are available marks. Evidence identifies what can be shown. The TA assesses the live outcomes.

| Criterion | Marks | Evidence and remaining check |
| --- | ---: | --- |
| All phones connect and a closed app rejoins | 1 | Physical client connectivity reported. Verify every team phone in metrics at once and close/reopen one. |
| Instant offline synchronization | 1 | Browser/native regression and team physical result. Rehearse B's airplane-mode return with server continuously up and no refresh. |
| Live metrics | 1 | Counts and rates tested and physically observed. Show two reacting to join, cut and a quick burst without reload. |
| Exact encapsulation | 1 | Fixed and automated in mixed browser transports and native encrypted send. Try V1's sample on the grading phones. |
| No message loss | 1 | Automated online and offline delivery. Use numbered sends to show no gaps in both exact scenarios. |
| No message duplication | 1 | Automated idempotency and replay once. Check both numbered scenarios for repeats. |
| Simultaneous connections | 1 | Automated idle and joining client, concurrent exact sends, and 64-client measurement. Rehearse the quiet phone and fourth device with the approximate 1-second delivery target. |
| Bidirectional exchange | 1 | Physical private bidirectional chat reported. Run the circle, short reply exchange and excluded-phone check. |
| Usable mobile UI and separate logs | 1 | Browser profiles and isolation regressions, physical use reported. Switch between two private conversations and show proper placement. |
| WebSocket whole chat | 1 | Automated and physically exercised. Show send, receive and airplane-mode recovery. |
| HTTP POST + SSE whole chat | 1 | Automated and physically exercised. Show independent selection and live and catch-up paths, or explain if the TA requests one live mode. |
| Explain the protocol difference | 1 | Contract and defense guide ready. Explain upgrade and duplex frames, separate HTTP command and SSE stream, acknowledgements and framing. |
| Closed socket and surviving traffic | 1 | Loopback close and stats cleanup in 6,030 ms. Time the WS airplane cut and show surviving traffic on actual grading hardware. |
| Clean, modular, documented code | 1 | Responsibilities and symbol map documented. Team members need to locate and explain requested code within about 30 seconds. |
| Account feature 1 · register/login, bad password and storage | 1 | Physical registration/login reported. Rehearse wrong password and explain salt/hash fields with disposable evidence. |
| Account feature 2 · full history on second device | 1 | Independent browser session and persisted history tests. Demonstrate the same account on a second physical client. |
| Account feature 3 · accepted history survives restart | 1 | Production restart tests pass. Restart the actual grading command using the same DB file and reopen history. |
| Group feature 1 · create with at least three members and fan out | 1 | Physical groups reported and three-member test passed. Show creation and all live members receiving one send. |
| Group feature 2 · offline member catches up once | 1 | Both Chromium and WebKit pass the exact three-member replay case. Repeat on the grading devices. |
| Group feature 3 · private histories stay separate | 1 | Automated across WS and SSE. Open one-to-one histories after the group send. |
| PDF · WebSocket format and rules | 1 | Page 1 defines message types, fields, auth, ACK and behavior. |
| PDF · HTTP POST + SSE format and rules | 1 | Page 1 defines endpoints, HTTP replies and SSE data record framing. |
| PDF · differences | 1 | Page 1 compares duplex framing with the separate request and event paths. |
| PDF · accounts and persistent storage | 1.5 | Page 2 covers purpose, design and limits, worth 0.5 each. |
| PDF · groups | 1.5 | Page 2 covers purpose, design and limits, worth 0.5 each. |
| PDF · delivery latency | 1 | Page 3 gives method, units, workload, comparison table and explanation. |
| PDF · throughput | 1 | Page 3 gives deliveries/second, workload, table and interpretation. |
| PDF · delivery success | 1 | Page 3 gives the four-second deadline, numerator/denominator, table and observed scope. |
| PDF format | 1 | Three pages, single-spaced, 11–12 pt and PDF. Each rule is worth 0.25. Rendered and inspected all pages. |
| Soft copies | 0.5 | README and PDF exist, each worth 0.25. Verify both on the submitted revision. |
| PDF headings and bullet structure | 0.5 | Three headed sections, bullet narrative and a comparison table. |
| Repository layout | 1.5 | Separate server, browser, native, tests, tools and docs. Use the final branch link. |
| README overview and runnable instructions | 1.5 | Root setup and LAN defaults documented. Verify on the grading machine. |
| **Total available** | **34** | **14 technical, 6 selected features, 9 PDF and performance, 5 presentation and repository.** |

[V1 pass steps, implementation files and physical evidence by submark](requirements.md) · [Five-minute sequence](demo-guide.md) · [Oral defense and code navigation](study-guide.md)

## Remaining grading risks and final physical checks

1. **Time the WS airplane-mode cut on the final laptop and hotspot.** Have three phone accounts connected and note the observer laptop's additional stream if applicable. Keep the laptop Settings open. Put one WS phone in airplane mode three times. Time the drop by one for active connections and, for a distinct account with no other session, online users. Keep the other two phones chatting. Target about 10 seconds in the displayed counts. Check a graceful SSE tab close separately and record silent SSE timing if tested.
2. **Rehearse the exact online/offline numbers and text.** On both selected protocols, exchange the V1 Arabic and punctuation sample in both directions. Include real tabs and line breaks, literal `\n` and `\t`, and several rapid sends. Verify unique numbered online deliveries. Put B in airplane mode while the server stays up, send two or three numbered messages, then restore B without touching the app. Count each message and note reconnect status, delivery time and any promotion.
3. **Confirm all-phone concurrency and isolation.** With one phone idle, carry on the conversation between the others and connect a fourth client. Follow with paired simultaneous sends and a full circle. Verify an excluded phone and a second private conversation receive none of the wrong messages.
4. **Rehearse the proposed extras.** Register and sign in, show wrong-password rejection, open the same account on another device, restart the same persistent SQLite file and confirm an accepted message remains. Create a three-member group, send to all, then go offline with one member and repeat. Check one copy per missed message and no group entries in private logs.
5. **Time the whole script within five minutes.** Confirm the grading laptop's LAN address or QR, tested hotspot, Expo Go session, auto-lock settings, prepared demo accounts, trusted HTTPS if used, TA appointment and team attendance. Rehearse each member's one-minute defense with exact code navigation. Record the network, times, versions and observations. [Demo and evidence plan](demo-guide.md)

The four unselected options remain available. The encryption implementation stores opaque ciphertext and nonce, and keys are shared out of band. V1's specific application-log demonstration would need separate evidence. The raw UDP/TCP tools compare echo and burst traffic. The full chat service uses TCP, so the UDP chat, UDP drop-recovery and full feature checks cannot be claimed. Physical direct P2P and relay fallback were team-reported. If selected later, capture phone-to-phone proof that the relay carried signaling and the direct message bypassed it. Expo Go supplies the observed native comparison environment. A release build or additional Wi-Fi benchmark represents an optional measurement under the proposed feature selection. [Optional feature audit](requirements.md)

## Files updated and publication audit

| Files | Reason |
| --- | --- |
| `server/src/server.js`, `server/test/heartbeat.test.js` | Independent WS/SSE timers and regression coverage for silent cleanup, stats and surviving communication. |
| `client/js/messaging.js`, `mobile/src/connection.js` | Preserve exact nonblank text when queuing. |
| `client/dev/refresh.test.cjs`, `mobile/test/connection.test.mjs` | Exact text and concurrency, complete offline group replay and native encrypted text coverage. |
| `README.md`, `server/README.md`, `client/README.md`, `mobile/README.md`, `client/API-CONTRACT.md` | LAN startup, wire/liveness behavior, live statistics, HTTPS trust and device retest boundaries. |
| `docs/requirements.md`, `docs/demo-guide.md`, `docs/study-guide.md`, `docs/workflow.md` | Criterion-by-criterion V1 procedures, five-minute rehearsal, A/B/C defense navigation and submission logistics. |
| `docs/design-report.md`, `docs/design-report.pdf`, `docs/project-evaluation-v1.pdf` | Editable report, verified three-page PDF and unchanged official handout. |
| `docs/verification.md`, `docs/final-report.md` | Current evidence, limitations and submission readiness. |

The remote `final-integration` branch was verified at `027d911` and default `main` at `132b48c`, with six commits on the integration side and zero unique to `main`. The previously pushed branch is a descendant of `main` and can fast-forward from that verified state. This pass remains local for review. Share the approved exact branch or commit link with the TA after publication. [Integration branch](https://github.com/OmxrrEhab/Networks-Messaging-Project/tree/final-integration)

Git reachable history includes 20 non-merge commits under G3MY, 10 under Omar Ehab, 5 under Ahmed Elbassouni and 4 under OmxrrEhab. All six existing commits ahead of `main` are attributed to Omar Ehab. The five-commit author has substantive account, session, database and test contributions. The spread and multiple author strings create a potential individual grading risk under V1. Match the names and GitHub identities to the approved roster and review each member's actual work. Git author strings alone cannot establish equivalence or effort. The audit found no tracked `.env`, SQLite/database files, private TLS keys, installed dependency trees or build output, including the inspected reachable filenames. The folder structure and required README/PDF are present. [Team workflow](workflow.md)

## Submission checklist and next steps

- [ ] Agree on registration/persistence and group messaging as the two graded features.
- [ ] Confirm the approved three-person roster, formation receipts, assigned TA, scheduled slot and attendance.
- [ ] Run and log the V1 laptop and three-phone rehearsal, including the WS cleanup stopwatch results. Time the chosen demo sequence within five minutes.
- [ ] Confirm each team member's genuine contribution links and practice code navigation and one-minute answers.
- [ ] Review the working-tree diff and three-page PDF. Publish only after team approval and verify the exact submitted link opens both `README.md` and `docs/design-report.pdf`.

[Design report PDF](design-report.pdf) · [Editable source](design-report.md) · [Final demo](demo-guide.md) · [Defense guide](study-guide.md)

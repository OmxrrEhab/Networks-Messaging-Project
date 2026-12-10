# Final integration report

## READY WITH DOCUMENTED LIMITATIONS

The laptop service, two real-time protocols, browser and native clients, and all six additional feature implementations are integrated. Automated verification passed on the available host. A physical iPhone 13 run confirmed native app functionality and live server statistics and measured matched Safari and Expo Go WebSocket RTT. The three-phone rehearsal and device-specific checks below remain open. [Requirements and evidence](requirements.md) · [Physical comparison](web-vs-native.md)

## Mandatory and additional completion

The core includes a LAN listener, concurrent users, bidirectional private chat, separate conversation logs, WebSocket and HTTP POST/SSE interoperability, reconnect catch-up, durable retries, duplicate suppression, stream isolation and authenticated live stats. Production and fixture tests are reported separately. LAN-IP health and live HTML passed from a clean Windows snapshot. The team still needs to time the three-phone rehearsal and attend the assessment. [Verification](verification.md) · [Demo](demo-guide.md)

| Additional feature | Final implementation and evidence |
| --- | --- |
| Accounts and persistent history | Real registration, login, logout, authorization and SQLite history. Production tests verified restart and the Chromium test restored history on another session. |
| Multi-user groups | Browser and native can create groups and exchange messages. Production tests covered membership and group fanout, including offline delivery. |
| Symmetric E2E encryption | Both clients use compatible authenticated secretbox payloads. Tests checked wrong and correct keys, Unicode interop, opaque stored ciphertext and group delivery. |
| Web versus native | Both clients measure first-transmission-to-server-ACK RTT. A matched iPhone 13 run collected 20 samples per app. Safari averaged 23.9 ms and React Native in Expo Go averaged 45.8 ms. [Physical comparison](web-vs-native.md) |
| UDP versus TCP | Controlled actual sockets returned 500/500 echoes per mode. A second two-process run exercised the burst script and exposed differing observed loss. |
| Peer-to-peer | Browser WebRTC direct delivery, reload persistence and lost-peer-ACK fallback passed. Standalone TCP peers exchanged messages without a relay. Direct versus relayed paths were measured. |

## Confirmed problems and fixes

| Area | Problem found | Integrated correction |
| --- | --- | --- |
| Entry points | Root startup, setup and timing commands described the earlier versioned fixture while both clients called the production API. | Root startup serves the production UI and API. Root install supplies production dependencies. Root tests include both suites. Benchmarks default to real accounts on a disposable SQLite file. Fixture runs still have explicit entry points. |
| Replay | Live frames and receipt changes could advance a reconnect cursor ahead of offline messages. | Keep catch-up progress independent of live arrival. Merge by UUID and retain the correct reconnect state across transport and account transitions. |
| Send and receipt recovery | The native queue could send before durable local staging. Receipt transport could be mistaken for confirmed delivery. Lost peer ACK could block a server receipt after fallback. | Persist exact payloads before dispatch, retry ambiguous sends by same ID, consume authoritative receipt confirmations and merge direct/fallback copies. |
| Server reliability | Conflicting payloads could reuse a prior message ID, payload validation was incomplete, and stream/startup cleanup was fragile. | Check idempotency by sender and stable content, validate bounded requests, acknowledge durable writes, clean up on closure, and test restart and failed database write recovery. |
| Authentication and authorization | Browser stream credentials used URL queries and sessions previously stored reusable tokens. Stale tab state could conflict with the current account. | Same-origin HttpOnly cookies, browser account consistency checks, Bearer headers for native, token digests with migration, bounded auth work, session expiry, revocation, and per-conversation authorization. |
| Native client | Group creation and endpoint encryption were absent, and native voice was playback-only. | Added group creation, matching secretbox, SecureStore credentials/secrets, microphone capture and live stats. |
| Measurement | Existing headline results used fixture identities. The LAN echo tool could count late or duplicate replies and had ambiguous burst timing. | Measured production WS/POST/SSE, scaling, groups and encryption. Measured actual topology variants and defined unique echo deadlines, rate windows and percentile computation. |
| Developer setup | A third contract stub and older draft PDF diverged from the production implementation. | Replaced the stub with a pinned production browser test. Replaced the older report with the integrated three-page design PDF and its editable source. |

## Tests and measured outcomes

- **52 combined tests passed** in the clean Windows snapshot on Node 26.13.0 and 24.22.1. The production database failure case deliberately triggers an error, verifies that no success ACK is returned, then retries.
- **Production Chromium E2E passed** at phone viewport width. It covers mixed WS/SSE, reconnect and outbox, groups, receipts, encryption, simulated microphone, direct P2P, history and session isolation. A clean-snapshot run with valid comparison settings passed. An invocation with zero samples was rejected by the runner's 1–100 sample setting.
- **2 native protocol and crypto tests passed**, including in the clean snapshot. Node substitutes for device storage and platform lifecycle interfaces. Expo Doctor passed 20/20, Expo fingerprint ran successfully, and Android and iOS Hermes bundle exports passed.
- **8,160/8,160 expected production benchmark deliveries** across 16 workloads, peaking at 64 open client connections. At 64 clients, WS averaged 34.238 ms and 934.0 deliveries/s, while POST/SSE averaged 52.591 ms and 606.9 deliveries/s. Both delivered 1,920/1,920 in that workload.
- **Raw socket observations** used 500 rounds per variant. TCP/UDP mean RTT was 0.0724/0.0532 ms, and direct/relayed TCP mean RTT was 0.0701/0.0900 ms. In the separately paced burst tool, the 500-message burst yielded 500 TCP and 459 UDP echoes by the deadline.
- **Browser timing** observed 50/50 visible deliveries in each of WS relay, direct WebRTC and encrypted WS relay. This run included browser automation and rendering on one Windows host, and the relative relay/direct order varied across runs.
- **Dependency review** reported zero known production vulnerabilities in root, server and native npm audits. Repository checks found no unmerged paths or tracked dependency directories, databases, private keys, or local environment files.

[Detailed test evidence and reproduction](verification.md) · [Raw production benchmark](benchmark-results.json) · [UDP/TCP and peer experiments](variants.md)

### Physical iPhone 13 comparison

Both applications ran on the same handset against the same messaging server. Each used WebSocket for unencrypted private messages. RTT was measured on the sender from the first transmission attempt until receipt of the matching server acceptance ACK. The interval includes server processing and excludes the time a message spends queued before its first attempt. The p95 is the nearest-rank 95th percentile of the 20 samples per app.

| Client | Samples | Mean RTT (ms) | p95 RTT (ms) |
| --- | ---: | ---: | ---: |
| Safari web app | 20 | 23.9 | 28.0 |
| React Native in Expo Go | 20 | 45.8 | 52.2 |

Safari's mean RTT was about 47.8% lower than Expo Go's in this run, using the native mean as the denominator. Native app functionality and live server statistics were also verified on the same handset. The comparison covers one handset, one server, and 20 samples per client. It characterizes the native app running inside Expo Go. A standalone release build and other devices or workloads would need their own measurements. [Measurement method and scope](web-vs-native.md)

## Deployment, limitations and submission

| Priority | Outstanding item | Required evidence or action |
| --- | --- | --- |
| High | Physical demo verification | Run all three phones on the demo LAN, show mixed protocols, disconnect and reconnect, and test server restart. |
| High | Private assessment logistics | Confirm assigned TA, the three-person approval recorded by the team, roster, formation receipt and the appointment. Rehearse under five minutes, bring all members and print the report. |
| Medium | Device trust and audio | Check certificate trust, microphone permissions and codec playback on each required phone. Test physical WebRTC with the intended AP configuration. |
| Medium | Physical LAN performance | Repeat the controlled procedure on the scheduled demo Wi-Fi. Use two team computers for the raw-socket LAN experiment if available. |
| Low | Scope of the LAN implementation | Groups fix members at creation. Full history is returned in one response. WebRTC phone-to-phone mode is browser-only and direct messages stay in local endpoint history. Native cold-start session validation requires server reachability. |

Review the GitHub submission link and final diff before assessment. The report is three A4 pages, bullet structured, single-spaced and uses 11–12 pt text. The markdown source is editable. The handout also requires a physical copy and each student's oral defense. [Design PDF](design-report.pdf) · [Editable source](design-report.md) · [Study guide](study-guide.md) · [GitHub workflow](workflow.md)

AI assisted final integration review, implementation changes, automated tests, measurement tooling and documentation. The iPhone 13 measurements are team-reported. Each team member should validate their assigned work and rehearse tracing it through the integrated system.

## Branch and review handoff

The integration and physical-device evidence are on `final-integration`. `132b48c` is the baseline for the original integration inventory below. `origin` targets the existing team GitHub repository.

**Suggested pull request title**

Integrate and verify the CSEN 503 LAN chat system

**Suggested pull request description**

- Use the production LAN server from root and complete browser/native transport and account integration.
- Fix reconnect and duplicate handling, session auth, delivery confirmation, and peer fallback. Add native group creation, E2E encryption, voice capture, and monitoring.
- Compare WebSocket and POST/SSE on the real service, and document the UDP/TCP, direct/relay, and encryption results.
- Include automated server, browser and native test evidence, Expo Doctor and Android/iOS bundle exports, and the matched physical iPhone 13 RTT results. The three-phone demo rehearsal remains open.
- Include the requirement matrix, measured observations, three-page design report, demo plan and oral-defense guide.

## Original integration file inventory

### Added (11)

```text
client/dev/browser.test.cjs
client/js/localMessages.js
docs/demo-guide.md
docs/design-report.md
docs/design-report.pdf
docs/final-report.md
mobile/src/crypto.js
mobile/src/secrets.js
mobile/test/connection.test.mjs
server/test/integration.test.js
tools/live-benchmark.js
```

### Modified (59)

```text
.env.example
.gitignore
README.md
client/API-CONTRACT.md
client/README.md
client/dev/package-lock.json
client/dev/package.json
client/js/api.js
client/js/app.js
client/js/e2e.js
client/js/messaging.js
client/js/metrics.js
client/js/p2p.js
client/js/store.js
client/js/transport/baseTransport.js
client/js/transport/mockTransport.js
client/js/transport/sseTransport.js
client/js/transport/transport.js
client/js/transport/wsTransport.js
client/js/ui/chatListView.js
client/js/ui/chatView.js
client/js/ui/newChatView.js
client/js/ui/settingsView.js
client/js/voice.js
docs/benchmark-results.json
docs/report-accounts-database.md
docs/requirements.md
docs/study-guide.md
docs/team-contract.md
docs/variants.md
docs/verification.md
docs/web-vs-native.md
mobile/App.js
mobile/README.md
mobile/app.json
mobile/package-lock.json
mobile/package.json
mobile/src/api.js
mobile/src/connection.js
mobile/src/metrics.js
mobile/src/screens/ChatScreen.js
mobile/src/screens/ChatsScreen.js
mobile/src/screens/LoginScreen.js
mobile/src/screens/StatsScreen.js
mobile/src/store.js
mobile/src/voice.js
package-lock.json
package.json
server/README.md
server/bench/README.md
server/bench/udp-tcp.js
server/src/db.js
server/src/server.js
server/src/tls.js
server/test/accounts.test.js
server/test/db.test.js
server/test/server.test.js
test/fixtures.js
tools/benchmark.js
```

### Removed (2)

```text
client/dev/contract-stub-server.js
docs/design-report-draft.pdf
```

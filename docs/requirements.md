# CSEN 503 requirements and verification

The page references follow the Winter 2026 V0 handout dated 30 September 2026. Check course announcements for the grading updates mentioned on page 2. [Official handout](../Project%20Description.pdf)

## Decisions from the handout

- The written handout specifies four students. Person B reports that the instructor approved a three-person team and implementation of all six listed extras. The team uses that approval for ownership and scope. The written same-TA rule and cross-tutorial allowance are recorded below.
- The assessed system uses one laptop as the server and each team member's phone as a client. Shared Wi-Fi and a mobile-friendly web client are allowed.
- The core requires at least two application-layer protocols. The initial brief chooses WebSocket and HTTP POST with Server-Sent Events (SSE). The implementation should document each protocol's rules, syntax, and exchange formats.
- The written handout calls for two additional features. This team plans all six examples under the reported approval. Direct peer messaging runs as a separate architecture variant alongside the main client–server app. The UDP/TCP comparison also runs independently.
- The report must present three measured performance metrics and at least one comparison for the additional functionality. The handout lists possible measurements and does not name three required metrics.
- Any programming language and its available libraries may be used. Students must lead design, validate AI-assisted work, understand all components, and contribute meaningfully to the shared GitHub repository.

## Requirements and verification matrix

Person B owns the main server and networking experiments. A has the proposed mobile web and native client ownership. C has the proposed account, group, and cryptography ownership. See [the teammate handoff](team-contract.md) for file boundaries and [test and measurement evidence](verification.md) for the conditions behind the observed results.

| ID | Source | Requirement or choice | Classification | Owner | Implementation and evidence | Dependencies or verification |
| --- | --- | --- | --- | --- | --- | --- |
| TEAM-01 | pp. 1–2 | Assigned team, same TA, correct GUC emails, and form confirmation | Mandatory | All | Three-person exception reported by Person B | Assigned roster and submitted form require team confirmation. The handout's deadline was 10 October 2026 at 06:00 Cairo time. |
| NET-01 | pp. 1–2 | All team phones connect to the laptop server, worth 1 point | Mandatory | B + A | Laptop LAN health verified. Two physical phones returned `{"status":"ok"}` on 2026-12-01. | Confirm any remaining phone and real client sessions on the demo Wi-Fi. |
| NET-02 | p. 3 | Multiple simultaneous client connections, worth 1 point | Mandatory | B | Concurrent fixture tests, WS/SSE capacity recovery, and a 64-client benchmark passed. | Repeat with team phones. |
| NET-03 | p. 3 | Bidirectional live exchange between all connected clients, worth 1 point | Mandatory | B + A | Transport interoperability passed for all four sender/recipient combinations in `test/transport.test.js`. | Awaiting mobile integration. |
| REL-01 | p. 3 | Automatic chat-log synchronization when a client reconnects, worth 1 point | Mandatory | B + A | Replay and concurrent live delivery verified in `test/transport.test.js`. The stream drains SQLite automatically after connection. | A must integrate the persisted cursor and display. Verify a phone reconnect without manual refresh. |
| REL-02 | p. 3 | No message loss, worth 1 point | Mandatory | B + A | Commit, rollback, offline replay, and restart tests passed in `test/mailbox.test.js` and `test/transport.test.js`. | The client must retry unsatisfied outbox items and persist received entries. Verify the integrated app under interruption. |
| REL-03 | p. 3 | No message duplication, worth 1 point | Mandatory | B + A | Concurrent retries and idempotent ACK verified. The SQLite sender/client ID key blocks repeat acceptance. | Awaiting integrated client deduplication after replay or an interrupted ACK. |
| APP-01 | p. 3 | Correct encapsulation, worth 1 point | Mandatory | B | Implemented and tested in `server/protocol.js` and `server/create-server.js`. | Mobile integration should confirm parsing against the contract. |
| APP-02 | p. 3 | Responsive and functional UI with separate chat logs for different users, worth 1 point | Mandatory | A | Assigned to another team member | Test distinct conversations and offline recovery on each team's phone. |
| APP-03 | p. 3 | Clean, modular, documented code, worth 1 point in the demo | Mandatory | All | Person B's modules, README, study guide, and handoff are available. | Awaiting review of the integrated codebase. |
| APP-04 | p. 3 | Real-time server metrics and statistics, worth 1 point | Mandatory | B + A | Authenticated endpoint tested with active connections and traffic. A controlled-clock test verified rolling rates. | Awaiting optional UI display and live demo. |
| APP-05 | p. 3 | A closed client socket leaves other connections operational, worth 1 point | Mandatory | B | Abrupt WS and SSE closure, connection-slot reuse, and surviving traffic passed. A controlled test modeled a stalled SSE write. | Repeat on the demo network. |
| APP-06 | pp. 3–4 | Two different application-layer protocols, worth 3 demo points and 3 report points for the description | Mandatory | B + A | Distinct versioned WS commands and HTTP POST plus named SSE events implemented and tested. The handoff documents both. | Awaiting mobile adapters and demonstration. |
| EXT-01 | p. 3 | User registration and persistent database storage with full history across devices | Additional | C + A + B | Partially implemented. SQLite history and reopen passed in fixture tests. | C supplies registration and real sign-in. A verifies a second device under the same account. |
| EXT-02 | p. 3 | Multi-user group chat | Additional | C + B + A | Partially implemented. B's group fanout, outsider isolation, and offline delivery passed with fixture groups. | C supplies persistent membership and authorization. A integrates group UI. |
| EXT-03 | p. 3 | Symmetric end-to-end encryption | Additional | C + A + B | Awaiting integration. Opaque encrypted envelopes passed through B's server in fixture tests. | Implement endpoint keys and cryptography, then verify actual encryption, authentication, and decryption on devices. |
| EXT-04 | p. 3 | Comparative mobile web and native mobile implementation | Additional | A + B | Assigned to A. B shares the transport and API contract for both clients. | Implement both clients and measure under matched conditions. |
| EXT-05 | p. 3 | UDP versus TCP performance comparison | Additional | B | Implemented and measured in `tools/variants/compare.js` and [the variants report](variants.md). | Observed on IPv4 loopback. Physical network comparison remains open. |
| EXT-06 | p. 3 | P2P communication in place of client–server | Additional | B + A | Standalone console variant sends directly between two peers. Two-process messaging test and direct/relay benchmark passed. | Physical peer test and any mobile presentation remain open. Main-system history and accounts belong to the client–server app. |
| EXT-07 | pp. 3–4 | Demonstrate additional features and describe them in the report | Mandatory | All | All six examples planned under reported approval. The draft describes B's pieces and dependency status. | Demo and final integrated report pending. Examples carry 3 points each in the written checklist. |
| PERF-01 | p. 4 | Report three performance metrics, worth 1 point each | Mandatory | B + All | Recorded end-to-end mean latency, delivered throughput, and delivery success for both modes. | Measured loopback with fixture accounts and in-memory SQLite. Final demo-network measurements remain open. |
| PERF-02 | p. 4 | At least one comparison for the additional functionality | Mandatory | B + A + C | Measured group versus direct fanout, UDP versus TCP, and direct peer versus relay. | Web/native and encrypted/plaintext measurements require integrated client and crypto code. |
| DEL-01 | pp. 1–2 | Schedule a 10-minute TA appointment in teaching week 11 or 12. The CMS scheduling link is posted in week 10. | Mandatory | All | Awaiting team scheduling | Confirm the assigned TA, slot, and attendance. Project is due at the appointment. |
| DEL-02 | p. 1 | Show live messaging within five minutes with a working setup at the start | Mandatory | All | Backend and loopback rehearsal scenarios ready. | Awaiting team integration and physical device testing. Technical delays or absent members can reduce the grade. |
| DEL-03 | pp. 2, 4 | Online GitHub repository link, clear directory structure, documented code, and meaningful individual contributions | Mandatory | All | The GitHub remote and Person B branch were reachable during the pre-PR review. | Submit the link and confirm all team contributions. Repository structure and documentation carry 3 report points. |
| DEL-04 | pp. 2, 4 | Bullet-point design PDF, at most three pages, single-spaced, font size 11–12. Upload the PDF to the repository and give the TA a physical copy. | Mandatory | All | [Three-page draft](design-report-draft.pdf) generated and visually checked. | Add integrated client and phone evidence before submission. Page limit and formatting carry 1 point. Copy delivery and organized bullets carry half a point each. |
| DEL-05 | pp. 2, 4–5 | Oral defense with one minute per member and coherent explanations linked to code and design | Mandatory | All | [Person B study guide](study-guide.md) covers the actual source and readiness checklist. | Awaiting team rehearsal. Each student leads design and validates their work. Oral defense can result in individual 0%, 50%, or 100% deductions. |
| DEL-06 | pp. 4–5 | Meet course participation and conduct conditions | Mandatory | All | Awaiting team confirmation | Form submission, assigned team membership, GitHub repository and contribution, actual project work, attendance, coherent defense, and respectful conduct are covered by the zero-grade policy. |

## Networking test checklist

- [x] Start and stop the server, terminate WS and SSE streams, and verify surviving traffic.
- [x] Verify all four sender–recipient combinations using WebSocket and HTTP POST/SSE.
- [x] Reject invalid and unauthorized requests. Verify group fanout and outsider isolation with fixture membership.
- [x] Verify unique server IDs, retries, durable recovery, idempotent ACKs, and ordered replay with live traffic.
- [x] Compare both protocols using matched payloads, concurrency, and delivery criteria. Record connection counts and transmission rates.
- [x] Verify account and group interfaces and encrypted envelope handling with fixtures. Verify disk-backed message persistence across restart.
- [x] Verify revocation across request-body reads, asynchronous directory calls, and live delivery; verify shared connection capacity and recovery.
- [x] Install and run both CLI entry points from clean files. Verify the integrated CLI with a temporary adapter and a trusted test certificate.
- [x] Confirm Wi-Fi health on two physical phones. See the dated entry in [test evidence](verification.md).
- [ ] Verify actual account, group, encryption, native client, and browser chat state integrations.
- [ ] Run the complete live demo on the actual laptop and team phones. Record physical-device results separately from loopback results.

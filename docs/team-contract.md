# Team integration contract

The three-person team is using the instructor approval reported by Person B and plans to cover all six additional feature examples. The primary application runs on one laptop and serves phones on the LAN. UDP/TCP and direct peer experiments run independently. The team can implement the account, client, and networking components in parallel through the interfaces below.

## Ownership

| Member | Primary files | Deliverables |
| --- | --- | --- |
| A | `client/web/**`, `client/native/**`, client-specific tests | Mobile web UI and native phone app, separate private and group chats, both transport adapters, per-account local history and cursor, local outbox and retry, encryption UI and crypto integration, mobile web/native comparison. |
| B | `server.js`, `server/**`, `tools/**`, networking tests and fixtures in `test/` | LAN startup and TLS configuration, WebSocket and POST/SSE, routing and durable SQLite mailboxes, acknowledgements, reconnection and metrics, UDP/TCP and direct/relayed peer experiments, networking test evidence. |
| C | `accounts/**`, `security/**`, account, group, and crypto tests | Registration, login and session revocation, account directory, group membership and authorization, account/group persistence, symmetric encryption utility and cross-platform test vectors, key onboarding and rotation design. |

The team reviews changes to this contract, `package.json`, `package-lock.json`, `.env.example`, and shared integration fixtures. Each owner can modify their own files. Coordinate a PR with the other owners for public API changes. Use [the GitHub workflow](workflow.md) for branch and merge order.

## Runtime and services

- Install Node.js 24 or later and run `npm ci`. The server uses the `ws` package and built-in SQLite and HTTP modules. Each client chooses its platform implementation for the same contracts below.
- Set `MESSAGING_SERVICES=./accounts/messaging-services.js` for `npm start`. C supplies this CommonJS module. B owns the mailbox schema and its migrations. C owns the distinct account and group schema. Use stable account IDs in both stores. Account/group providers communicate through functions, with no dependency on mailbox SQL.
- For browser sign-in, C issues the `session` cookie using an opaque base64url token. For TLS deployment set `Path=/; HttpOnly; SameSite=Lax; Secure`. Serve the browser UI and API from the same origin so browser `WebSocket` and `EventSource` can send that cookie. Configure `TRUSTED_ORIGIN` to the exact browser origin if needed. For a native client, send `Authorization: Bearer <token>` on HTTP requests and WebSocket upgrades. Keep tokens out of URLs and logs.
- Set `HOST=0.0.0.0` and connect phone clients to the laptop's LAN address for the Wi-Fi test. Use `TLS_CERT` and `TLS_KEY` with a certificate trusted by the phone when sending real credentials. Use `https:` and `wss:` with TLS.

```js
// accounts/messaging-services.js exports
verifySession(token)                          // { userId, expiresAt? } | null
userExists(userId)                            // boolean
groupMembers(groupId, senderId)               // string[] | null
handleApplication(request, response, { url }) // boolean, optional
close()                                       // optional shutdown hook
```

Each method can return its value directly or return a promise. `expiresAt` uses epoch milliseconds. Expired, revoked, and unknown sessions return `null`. `groupMembers` returns the authorized membership snapshot including `senderId`, or `null` when unavailable. C checks authorization before returning members. The handler receives account/group/static paths outside B's routes and returns `true` after handling a response or `false` to let B return 404. C authenticates and authorizes the routes it implements.

`verifySession` may be called more than once per request. The server checks sessions again after asynchronous work before a new send or HTTP ACK changes the mailbox. It also rechecks the session before sending each backlog or live delivery page and during heartbeat checks. The provider should support repeated and concurrent reads of the same token.

## Client structure

- The mobile web client can use standard JavaScript and the browser's WebSocket, EventSource, Fetch, and IndexedDB APIs. Keep its conversation views independent of the selected transport.
- Both clients should give their WS and POST/SSE adapters the same operations for connect, send, acknowledge, load history, and close. The adapters translate wire frames into the same local message records. A local outbox, mailbox, and cursor store handle retries and reconnects for either adapter.
- The native client uses the same JSON and SSE formats with its platform networking and storage APIs. A selects the native toolchain based on the team's phones and submits the comparison using matched test conditions.
- The account and group store provides stable IDs and revocable sessions. The networking mailbox has its own SQLite file and uses the same IDs through adapter calls. Client encryption depends on local keys and the common payload contract.

### Proposed account and group routes for A and C

Use these paths to start development. Agree on the final contract in a joint PR before connecting against a real provider. Use the messaging error envelope for these routes too.

| Request | Request body | Success response |
| --- | --- | --- |
| `POST /api/accounts/register` | `{"username":"alice","password":"…"}` | `201 {"user":{"id":"alice-id","username":"alice"}}` |
| `POST /api/accounts/session` | `{"username":"alice","password":"…","client":"browser"}` or `client: "native"` | `200 {"user":{"id":"alice-id","username":"alice"},"expiresAt":1796126400000}` and browser cookie. Native response also carries `token`. |
| `DELETE /api/accounts/session` | None | `204` after revocation and cookie clearing, where applicable. |
| `GET /api/accounts/me` | None | `200 {"user":{"id":"alice-id","username":"alice"}}` |
| `GET /api/accounts/users` | None | `200 {"users":[{"id":"bob-id","username":"bob"}]}` |
| `GET /api/groups` | None | `200 {"groups":[{"id":"team","name":"Team","memberIds":["alice-id","bob-id"]}]}` for the signed-in member's groups. |
| `POST /api/groups` | `{"name":"Team","memberIds":["bob-id"]}` | `201 {"group":{"id":"team","name":"Team","memberIds":["alice-id","bob-id"]}}`. Include creator. |
| `PUT /api/groups/team/members` | `{"memberIds":["alice-id","bob-id"]}` | `200 {"group":{...}}` after checking membership editing permissions. |

## Messaging protocol v1

IDs are case-sensitive, 1–128 characters, start with an ASCII letter or digit, and then allow letters, digits, `.`, `_`, `:`, and `-`. Text payloads are nonblank and at most 8,192 UTF-8 bytes. Requests and WebSocket command frames are limited to 64 KiB. Use UTF-8 JSON. The server determines `senderId` from the session and assigns `message.id`, `sequence` and `acceptedAt`. Client send commands supply only the fields shown. Set `to.kind` to `group` with a group ID for group chat.

### WebSocket

Open `/ws?after=0` over `ws:` or `wss:`. Send text frames. Commands have `v`, `op`, and `requestId`. Response events echo the `requestId` when available. Example send, response, acknowledgement, history and application ping frames follow.

```json
{"v":1,"op":"send","requestId":"req-1","clientMessageId":"m-client-1","to":{"kind":"user","id":"bob-id"},"payload":{"kind":"text","text":"Hello"}}
{"v":1,"event":"accepted","requestId":"req-1","receipt":{"messageId":"eec95a02-d81c-4166-b421-98a69a7231aa","sequence":23,"acceptedAt":"2026-12-01T10:00:00.000Z","duplicate":false}}
{"v":1,"op":"ack","requestId":"req-2","messageId":"eec95a02-d81c-4166-b421-98a69a7231aa"}
{"v":1,"op":"history","requestId":"req-3","after":0,"limit":100}
{"v":1,"op":"ping","requestId":"req-4"}
```

The corresponding events for the last three commands are `acked` with `ack`, `history` with `{entries,nextAfter,hasMore}` at the top level, and `pong`. On connection the server emits `{"v":1,"event":"ready","sessionId":"<connection UUID>","userId":"alice-id"}`, then sends backlog and live `{"v":1,"event":"message","entry":{...}}` events. `sessionId` identifies this stream and confers no authentication.

### HTTP POST and SSE

| Request | Success |
| --- | --- |
| `GET /health` | `200 {"status":"ok"}`, public. |
| `POST /api/v1/messages` | `201 {"receipt":{...}}` on first acceptance. HTTP 200 on a duplicate retry. |
| `POST /api/v1/messages/:messageId/ack` | Send JSON `{}`. Returns `200 {"ack":{"messageId":"…","acknowledgedAt":"…"}}`. |
| `GET /api/v1/history?after=0&limit=100` | `200 {"entries":[...],"nextAfter":23,"hasMore":false}`. `limit` defaults to 100 and accepts integers 1–100. |
| `GET /api/v1/events?after=0` | `200 text/event-stream`, then `ready` and `message` events. |
| `GET /api/v1/metrics` | Authenticated JSON snapshot for monitoring. |

Set `Content-Type: application/json` for POST requests. POST send body example:

```json
{"clientMessageId":"m-client-1","to":{"kind":"user","id":"bob-id"},"payload":{"kind":"text","text":"Hello"}}
```

The SSE `ready` event contains `{"sessionId":"<connection UUID>","userId":"alice-id"}`. Each `message` event has the entry directly in `data` and the sequence in `id`.

```text
id: 23
event: message
data: {"sequence":23,"message":{"id":"eec95a02-d81c-4166-b421-98a69a7231aa","clientMessageId":"m-client-1","senderId":"alice-id","to":{"kind":"user","id":"bob-id"},"payload":{"kind":"text","text":"Hello"},"acceptedAt":"2026-12-01T10:00:00.000Z"},"acknowledgedAt":null}

```

The JSON entry shape is common to WS message events and HTTP/WS history pages. The recipient `acknowledgedAt` is initially `null` and becomes an ISO timestamp for that account after acknowledgement. HTTP errors carry `{"error":{"code":"not_found","message":"User unavailable"}}`. WebSocket command errors use the same nested `error` with `v: 1`, `event: "error"` and the command's `requestId` if available. Handle 400 invalid input, 401 session failure, 403 origin denial, 404 unavailable resource, 405 HTTP method, 409 conflicting ID, 413 body size, 415 content type, 500 unexpected failure, and 503 capacity or shutdown. Treat `code` as the logic field and `message` as explanatory text.

### Client state and delivery

1. Persist outgoing entries with a fresh globally unique `clientMessageId` before first transmission. Reuse the same ID, destination, and exact payload for retries, including the encrypted envelope. An accepted receipt confirms the SQLite write and routing snapshot. A socket event can arrive before the receipt. Reconcile optimistic outgoing UI using `clientMessageId`, then store the server message ID.
2. The sender and authorized recipient accounts each receive a mailbox entry. The server records group membership when it accepts a send. Sender-owned and recipient-owned message views use the same server ID. For a private log, key incoming messages by `senderId` and outgoing messages by `to.id`. For group logs, key by the group ID.
3. On each device, scope local stores and cursor to the account and server. Apply each event in sequence to local storage, dedupe by `message.id`, and persist the processed sequence before acknowledging. Sequences can have gaps. The same entry can reappear on replay. Store the latest processed sequence only after prior entries on that stream have been applied.
4. Open or reopen the stream using `?after=<persisted sequence>`. Start at `0` on a new device to load account history automatically. Reopen on network recovery with bounded backoff. SSE `Last-Event-ID` reflects stream dispatch. The server uses the explicit `after` value so replay is tied to durable client state. A standalone history page can fill a view. Coordinate its cursor with the active stream to avoid skipping events not yet applied.
5. Send an application ACK only after local storage succeeds. ACK retries are idempotent, per account and message. An ACK is an application receipt. It neither marks a chat as read nor implies that every device for that account processed it. The server delivers each account's available entries independently to each connected device. Session refresh can require closing and reopening streams.

The metrics response has `activeConnections.{ws,sse,total}`, `acceptedMessages`, `acceptedByTransport.{ws,post}`, `duplicateSends`, `acknowledgements`, `deliveredEvents.{ws,sse}`, `uptimeSeconds`, and `last60Seconds.{acceptedPerSecond,deliveredPerSecond}`. A delivery event counts a write to a connection, including replay and multiple devices. Use deliberate client probes for end-to-end measurements.

## Symmetric encryption integration

C defines the authenticated encryption implementation and cross-platform vectors. A supplies the recipient context and displays encryption state on both clients. B's parser accepts the following envelope and stores and transmits its ciphertext without decrypting it.

```json
{"kind":"encrypted","algorithm":"AES-256-GCM","keyId":"team-key-1","nonce":"AAECAwQFBgcICQoL","ciphertext":"QUJDRA=="}
```

The example shows envelope syntax. `nonce` and `ciphertext` are bounded base64/base64url strings up to 256 and 48,000 characters. Have A and C agree on a 12-byte unique nonce per encryption, authentication tag placement, and shared AAD encoding. Proposed calls are `seal(plaintext, context)` and `open(envelope, context)`, with context containing `senderId`, `to`, `clientMessageId`, and `keyId`. Implement interoperable AES-GCM between the web and native clients using the same byte layout. Keep symmetric keys on endpoints and use an approved out-of-band key setup for the demo. Determine group key rotation on membership changes and how retained keys enable decrypting authorized history.

## Independent checks and rollout

1. **A** runs `npm run demo` against local fixture accounts, develops transport adapters from the examples, and tests lost receipts, offline replay, and dedupe locally. The fixture server prints temporary tokens for `alice`, `bob`, and `charlie`, who share the `team` group. A native or test client sends a fixture bearer token directly. For a same-origin browser client, `POST /demo/session` with the fixture bearer token sets the `session` cookie and returns 204 with `X-Demo-User`. `GET /demo/chat` provides a fixture-only manual check. Use a same-origin dev proxy that forwards HTTP, SSE and WebSocket for separate client development. Record web/native runs with the same protocol, workload, phone, and Wi-Fi settings for the comparison.
2. **C** tests registration, revocation, group membership rules, and crypto vectors independently. Wire the provider module, then verify browser cookie and native bearer sessions. Compare encrypted and unencrypted sends under matched conditions when both clients can decrypt actual encrypted messages.
3. **B** runs `npm test` and `npm run benchmark`. B also runs the commands in [the transport and peer experiments](variants.md). The fixture tests use real transports and SQLite mailboxes with in-memory user and group services.
4. **All** start the integrated application with the real service module, connect phones on Wi-Fi, exercise both same-protocol paths and cross-protocol exchange, recover missed messages without refresh, and show group, history, and encryption flows. Record actual evidence and remaining limitations in [the requirements matrix](requirements.md).

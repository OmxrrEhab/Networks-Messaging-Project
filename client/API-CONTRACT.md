# Integrated browser and native API contract

The production Node.js server serves the browser bundle and the HTTP, WebSocket and SSE endpoints. The clients share the message and conversation shapes below. The standalone versioned mailbox demo has its own contract.

## Sessions and REST endpoints

Browser clients POST `client: "browser"` at registration or sign-in. The server returns `{ user }` and sets a same-origin HttpOnly, SameSite=Strict cookie, with Secure on HTTPS. The browser sends the cookie automatically on Fetch, WebSocket and EventSource requests. Browser account requests also identify the expected account using `X-Chat-User`, or `?user=<id>` on stream connections. This value is a consistency check against the authenticated identity.

Native clients receive `{ user, token }` and send `Authorization: Bearer <token>` on authenticated requests and WebSocket upgrades. Use HTTPS and WSS to encrypt transport credentials. Logout revokes the session and closes its streams.

| Method and path | JSON request | Success |
| --- | --- | --- |
| `POST /api/register` | `{ username, password, displayName, client? }` | 201, session and user |
| `POST /api/login` | `{ username, password, client? }` | 200, session and user |
| `GET /api/me` | | Current user |
| `POST /api/logout` | | `{ ok: true }` |
| `GET /api/users` | | Users including presence |
| `GET /api/conversations` | | The signed-in user’s conversations |
| `POST /api/conversations/private` | `{ userId }` | Existing or new private conversation |
| `POST /api/groups` | `{ name, memberIds }` | 201, group with creator included |
| `GET /api/conversations/:id/messages` | | Authorized conversation history |
| `PUT /api/conversations/:id/pin` | `{ pinned }` | `{ conversationId, pinnedAt }` |
| `GET /api/messages/missed?since=<cursor>` | | New messages and older messages with updated receipts |
| `GET /api/stats` | | Transport counters, rolling rates and storage totals |
| `POST /api/send` | Message frame | ACK frame |
| `POST /api/receipt` | Receipt frame | `{ ok: true, conversationId, status, messageIds }` |
| `POST /api/signal` | Signal frame | `{ ok: true }` |

Errors use HTTP status and `{ error: "message" }`. JSON request bodies use `Content-Type: application/json`. A user has `id`, `username` and `displayName`, with `online` and `lastSeen` in directory results. A conversation has `id`, `type` (`private` or `group`), `name`, `members` and `createdAt`. A list returned to the signed-in member also has their `pinnedAt` value.

## Message and frame format

Clients transmit one JSON envelope per WebSocket text frame or HTTP POST send body:

```json
{
  "type": "message",
  "payload": {
    "messageId": "ebd833d6-481a-4fe3-9555-f83d2a4f969d",
    "conversationId": "example-conversation",
    "text": "Hello",
    "encrypted": false,
    "nonce": null,
    "sentAt": 1796817600000
  }
}
```

- The sender chooses the UUID and retains it on retry. The server authenticates the sender and supplies `senderId`, `senderName`, `serverTime`, `receiptTime`, `deliveredTo` and `readBy` on stored messages and push events. `sentAt` is client time in epoch milliseconds, and `serverTime` and `receiptTime` use one monotonically increasing server clock.
- Omitted `kind` means text. Voice uses `kind: "voice"`, `mime`, `durationMs` and base64 audio in `text`. `durationMs` is a positive integer up to 120,000. Encrypted text or voice uses base64 TweetNaCl secretbox ciphertext in `text` and a base64 nonce representing 24 bytes.
- A successful send returns `{ type: "ack", messageId, serverTime }`. A matching retry may add `duplicate: true`. The server rejects conflicting reuse of a message ID. WebSocket send rejection uses `{ type: "nack", messageId, error, status }`. Other WebSocket errors use `{ type: "error", message }`.
- The server pushes message frames and conversation, presence, user, pin, signal and receipt updates. A receipt request carries `type: "receipt"`, `conversationId`, `messageIds`, and `status: "delivered"` or `"read"`. Send up to 1,000 IDs. WebSocket replies with a `receiptAck` frame with the confirmed fields and echoes an optional `requestId`. A receipt broadcast also carries `userId` and `receiptTime`. Read implies delivered.
- A signal request contains `{ type: "signal", to, data }`. The recipient sees `{ type: "signal", from, data }`. WebRTC signaling is relayed between authorized contacts. The peer client verifies that direct payloads belong to its private conversation.
- Nonblank plain text is preserved as entered, including edge whitespace, Unicode, literal backslashes and line breaks. JSON encoding escapes characters for transport and decoding restores the original string. Plain text is bounded to 20,000 JavaScript code units, with an expanded ciphertext limit for encrypted text. Voice payloads are limited to 1,536,000 base64 characters. WebSocket frames and POST request bodies are limited to 2 MiB.

## Transport details and recovery

**WebSocket** opens `/ws` and handles sends, ACKs, signaling and server pushes in one connection. A browser sends its expected `user` and a random `clientId` per document. For an authenticated session, a new socket with the same `clientId` replaces its predecessor. Other tabs and devices use independent connections.

Each browser WebSocket attempt has 10 seconds to open, including recovery attempts while SSE carries messaging. Browser wake events leave an in-progress upgrade or initial verification running. Once the socket opens, the browser uses a separate 900 ms deadline for its authenticated `{ "type": "ping", "requestId": "…" }` and matching `{ "type": "pong", "requestId": "…" }` reply. It also probes liveness after resuming and opens a fresh socket if that check fails. Periodic browser probes and the 5-second message ACK deadline use their own timers. Retries back off while the server remains unavailable. The server sends standard WebSocket control-frame pings every three seconds and terminates a socket that misses the previous check, normally within about six seconds of a silent network loss. It closes invalid sessions with code 4001.

After two failed fresh WebSocket attempts, the browser also tries same-origin SSE. It switches messaging to HTTP POST + SSE once the server accepts the event stream. The WebSocket preference remains selected and one WebSocket attempt at a time continues on backoff. A verified WebSocket reply switches messaging back and closes the SSE stream. Message IDs, the outbox, history and signaling are shared across this handoff. The status bar and timing samples show the transport actually used.

**HTTP POST + SSE** opens an EventSource at `/sse`. The server sends `data: <JSON>\n\n` records and 15-second heartbeat comments. `POST /api/send` returns the acknowledgement in its response body. Receipts and signaling use their own POST endpoints. The browser’s EventSource normally reconnects on transient failures. The server retires closed responses and failed or persistently stalled writes. A comment has no application-level reply, so detecting a silent TCP loss depends on the connection and has no fixed six-second bound.

**Statistics** exposes `activeConnections.total`, `activeConnections.ws`, `activeConnections.sse`, `onlineUsers` and the `last60Seconds` rolling rates without a reload. `onlineUsers` counts distinct authenticated users with a live connection. During WebSocket promotion a verifying socket may briefly coexist with SSE while only the active transport handles messaging.

**History** reconnects by requesting conversations, users and `/api/messages/missed?since=<cursor>`. The browser starts at zero on a fresh page. After applying a complete snapshot, it advances its cursor using the snapshot’s greatest message and receipt timestamp. A live push or send ACK cannot advance that cursor past a missing offline entry. The server checks membership on both message storage and history access. Encrypted content is decrypted on the endpoints.

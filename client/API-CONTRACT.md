# API contract (proposal for the design meeting)

This is what the frontend (Person A) expects from the server (Person B) and the database (Person C).
**Nothing here is final.** Change it together in the meeting, then update `js/api.js` and `js/transport/` to match.

---

## 1. The message object

Every message looks like this, everywhere: on the wire, in the database, and on the phone.

| Field | Type | Who sets it | Meaning |
|---|---|---|---|
| `messageId` | string (UUID) | **sender phone** | Unique id. A resend keeps the SAME id → the server can ignore duplicates |
| `conversationId` | string | sender phone | Which chat (private or group) |
| `senderId` | string | server (overwrites) | Who sent it. The server takes it from the token so nobody can fake it |
| `senderName` | string | server (overwrites) | Display name, so phones don't need to look it up |
| `text` | string | sender phone | Plain text, OR base64 ciphertext if `encrypted` is true |
| `encrypted` | boolean | sender phone | `true` → `text` is locked (Feature 3) |
| `nonce` | string \| null | sender phone | base64, 24 bytes. Needed to unlock. `null` if not encrypted |
| `sentAt` | number (ms) | sender phone | Phone clock when Send was pressed (only for showing the time) |
| `serverTime` | number (ms) | **server** | When the server stored it. **Strictly increasing.** Used for order and for "what did I miss?" |
| `deliveredTo` | [userId] | **server** (from receipts) | Members (not the sender) whose phone received it → grey ✓✓ |
| `readBy` | [userId] | **server** (from receipts) | Members (not the sender) who opened the chat and saw it → blue ✓✓ |
| `receiptTime` | number (ms) | **server** | Last time `deliveredTo`/`readBy` changed. Same clock as `serverTime` |
| `kind` | `"text"` \| `"voice"` | sender phone | Missing = `"text"`. For `"voice"`, `text` holds the audio as **base64** (encrypted like text when `encrypted`) |
| `mime` | string | sender phone | Voice only: `audio/webm;codecs=opus` (Android/Chrome) or `audio/mp4` (iPhone) |
| `durationMs` | number | sender phone | Voice only: length, at most 120 000 |

> The server never needs to read `text`. With encryption ON it can't — that is the point.

---

## 2. Live frames (same JSON for BOTH protocols)

| Direction | Frame |
|---|---|
| phone → server | `{ "type": "message", "payload": { ...message without serverTime } }` |
| server → sender | `{ "type": "ack", "messageId": "...", "serverTime": 1764500000000 }` |
| server → sender | `{ "type": "nack", "messageId": "...", "error": "Not a member" }` (refused, don't retry) |
| server → members | `{ "type": "message", "payload": { ...full stored message } }` |
| server → members | `{ "type": "conversation", "payload": { ...conversation } }` (new chat/group you are in) |
| server → phone | `{ "type": "error", "message": "..." }` (optional, shown as a toast) |
| server → phones | `{ "type": "user", "payload": user }` (someone new registered) |
| server → phones | `{ "type": "pin", "conversationId": "...", "pinnedAt": 1764500000000 \| null }` (only to that user's own devices) |
| phone → server | `{ "type": "signal", "to": "<userId>", "data": {...} }` (P2P introduction, see below) |
| server → phone | `{ "type": "signal", "from": "<userId>", "data": {...} }` (only to `to`, only if they share a chat) |
| server → phones | `{ "type": "presence", "userId": "...", "online": true \| false, "lastSeen": 1764500000000 \| null }` |
| phone → server | `{ "type": "receipt", "status": "delivered" \| "read", "conversationId": "...", "messageIds": ["..."] }` (no ack) |
| server → members | `{ "type": "receipt", "status": "...", "conversationId": "...", "messageIds": ["..."], "userId": "<who got/saw them>" }` |

Rules for the server:
- Limits: text ≤ 20 000 characters; voice `text` ≤ 1.5 MB of base64; a frame/body ≤ 2 MB (`413` if bigger).
- Also serve the same app on **https** (port 3443, self-signed certificate): phones only allow the microphone on secure pages.
- Store first, **then** ack, then push to the other members' connections.
- If `messageId` already exists: **don't store again**, just ack again with the old `serverTime`.
- Push to **all** connections of each member except the sender's own connection (a user may have 2 devices).
- Presence ("last seen"): a user is **online** while they have at least one open WebSocket or SSE connection.
  When their first connection opens → push `presence` with `online: true`. When their last one closes →
  save `lastSeen = now` and push `online: false`. Push it to everyone who shares a chat with them.
- P2P (additional feature): `signal` frames are relayed untouched to the user in `to`. They carry the WebRTC
  offer / answer / ICE candidates. After that the two phones talk directly; P2P messages never reach the server.
  SSE phones send them with `POST /api/signal`.
- Receipts (WhatsApp ticks): add the user to the message's `deliveredTo` (and `readBy` if `"read"`; read implies delivered),
  ignore the sender's own messages and non-members, set `receiptTime` from the **same increasing clock** as `serverTime`,
  then push the receipt frame to all members of the chat. Only push the `messageIds` that actually changed.
- The phone shows: ✓ = stored on server · grey ✓✓ = in `deliveredTo` of **every** other member · blue ✓✓ = in `readBy` of every other member.

### Protocol 1 — WebSocket
- Connect: `ws://<laptop-ip>:3000/ws?token=<token>`
- Frames above, one JSON text frame each. Ack comes back on the same socket.

### Protocol 2 — HTTP POST + Server-Sent Events
- Receive: `GET /sse?token=<token>` → `Content-Type: text/event-stream`, each frame written as `data: {json}\n\n`
  (send a `: ping\n\n` comment every ~15 s so the connection doesn't time out)
- Receipts: `POST /api/receipt` with the `{type:"receipt", ...}` frame as the body → `200 { ok: true }`
- Send: `POST /api/send` with the `{type:"message", payload}` frame as the body
  - `200` → body is the ack frame
  - `4xx` → `{ "error": "..." }` (refused, phone won't retry; except `401`)
  - `5xx` / timeout → phone retries later

---

## 3. REST endpoints (normal HTTP + JSON)

All except register/login need the header `Authorization: Bearer <token>`.
Errors: any non-2xx status with body `{ "error": "human readable message" }`.

| Method & path | Body | Returns |
|---|---|---|
| `POST /api/register` | `{ username, password, displayName }` | `{ user, token }` |
| `POST /api/login` | `{ username, password }` | `{ user, token }` |
| `GET /api/me` | – | `user` |
| `POST /api/logout` | – | `{ ok: true }` (deletes this token) |
| `GET /api/users` | – | `[user]` |
| `GET /api/conversations` | – | `[conversation]` (only mine, each with MY `pinnedAt`: ms or `null`) |
| `PUT /api/conversations/:id/pin` | `{ pinned: true \| false }` | `{ conversationId, pinnedAt }` (max 3 pinned → `409`) |
| `POST /api/conversations/private` | `{ userId }` | `conversation` (returns the existing one if it already exists) |
| `POST /api/groups` | `{ name, memberIds: [] }` | `conversation` (creator is added automatically) |
| `GET /api/conversations/:id/messages` | – | `[message]` history of one chat |
| `GET /api/messages/missed?since=<serverTime>` | – | `[message]` in all my chats with `serverTime > since` **or** `receiptTime > since` (so ticks catch up after a reconnect) |

`user = { id, username, displayName, online, lastSeen }` (never the password; `lastSeen` = ms, or `null` if never connected)
`conversation = { id, type: "private" | "group", name, members: [userId], createdAt }`

---

## 4. Reconnecting (how missed messages come back)

Every time a phone becomes **online** (first connect AND every reconnect), the phone does:

1. `GET /api/conversations` → maybe I was added to a group while offline
2. `GET /api/messages/missed?since=<newest serverTime I have>` → everything I missed
3. Re-send everything still in my outbox (same `messageId`s → server de-duplicates)

This is the same for both protocols, so B and C only need to support the two endpoints above.

---

## 5. Questions to settle in the meeting
- [ ] Token format (random string from C's login, stored in a sessions table?)
- [ ] Port (3000?) and does B's server serve the `client/` folder as static files?
- [ ] Ask the TA: do WebSocket and HTTP POST + SSE count as our two application-layer protocols?
- [ ] Server statistics page — B's (e.g. `/stats`), not part of the phone UI?

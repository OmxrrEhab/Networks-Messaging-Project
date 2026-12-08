# Frontend (Person A) — LAN Chat phone interface

Mobile-friendly web app that runs in the phone's browser. Plain HTML + CSS + JavaScript modules
(no framework, no build step), so every line can be explained in the oral defense.

Covers: login/register · conversation list · private chats · **group chats (Feature 2)** ·
**end-to-end encryption (Feature 3)** · message display · connection status · responsive layout ·
offline outbox (no message loss) · de-duplication (no duplicates) · RTT metrics for the report.

---

## How to run it

### A. Mock mode (no server needed — use this while B and C are still building)
```bash
cd client
python3 -m http.server 8000          # or: npx serve .
```
Open `http://localhost:8000/?mock=1`. Log in as `ali` / `1234`.
Open a **second tab**, log out, log in as `sara` / `1234` → the two tabs can chat with each other.

> ES modules don't load from `file://`, so always open it through a little web server.

### B. Live mode (real server, real WebSocket / SSE)
```bash
cd server && npm install && npm start     # needs Node.js 22.13 or newer
```
Open the address it prints (`http://<laptop-ip>:3000`) on every phone on the same Wi-Fi.
Pages served by the server use live mode automatically. See `../server/README.md`.

`dev/contract-stub-server.js` is an older **in-memory test stub** (nothing is saved).
Prefer the real server; the stub is kept as a minimal example of the contract:
```bash
cd client/dev && npm install && node contract-stub-server.js   # then open /?live=1
```

---

## Folder structure

```
client/
├── index.html               page skeleton, loads the library + app.js
├── css/styles.css           all styles (phone first, side-by-side ≥ 800px, dark mode)
├── vendor/nacl-fast.min.js  TweetNaCl encryption library
├── js/
│   ├── app.js               starts the app, decides which screen is shown
│   ├── config.js            settings: mock/live, default protocol, timeouts
│   ├── store.js             everything the app knows (users, chats, messages)
│   ├── api.js               normal HTTP requests (login, chats, history, missed)
│   ├── messaging.js         send / receive / outbox / reconnect logic
│   ├── e2e.js               Feature 3: encrypt & decrypt
│   ├── metrics.js           RTT + encryption timing for the report
│   ├── mockBackend.js       fake server inside the browser (sample data)
│   ├── transport/
│   │   ├── transport.js     picks a protocol (all have the same shape)
│   │   ├── baseTransport.js ack waiting / timeouts shared by all
│   │   ├── wsTransport.js   Protocol 1: WebSocket
│   │   ├── sseTransport.js  Protocol 2: HTTP POST + Server-Sent Events
│   │   └── mockTransport.js fake pipe for mock mode
│   └── ui/
│       ├── dom.js           helpers: h(), avatar, time, modal, toast
│       ├── authView.js      login / register
│       ├── statusBar.js     green / yellow / red connection bar
│       ├── chatListView.js  conversation list
│       ├── chatView.js      open chat + encryption & group-info pop-ups
│       ├── newChatView.js   new private chat / new group
│       └── settingsView.js  protocol switch, stats, logout
└── dev/contract-stub-server.js   test-only fake server
```

---

## How it works (simple version)

**The picture:** screens (`ui/`) → brain (`messaging.js`) → pipe (`transport/`) → server.
Screens never talk to the network. They only read `store.js` and call functions.

**Sending a message**
1. You press Send → `messaging.sendText()`.
2. It makes a `messageId` (a UUID) **on the phone**.
3. If the chat has a secret, `e2e.encrypt()` locks the text.
4. The message goes into the **outbox** (saved in `localStorage`) and shows with 🕓.
5. The outbox is sent in order. When the server's **ack** comes back → ✓ and it leaves the outbox.
6. No ack (Wi-Fi died, timeout)? It stays in the outbox and is re-sent on reconnect /
   every 3 s. Same `messageId`, so the server won't store it twice.

**Receiving**: the server pushes `{type:'message'}` → it goes into the store → the screen redraws.

**No duplicates**: the store keeps messages in a `Map` keyed by `messageId`.
The same message arriving twice just replaces itself.

**Reconnect**: every time the status becomes *online* → ask the server for chats +
`missed?since=<newest serverTime I have>` → flush the outbox. (See `API-CONTRACT.md` §4.)

**Connection status bar**: 🟢 Online · protocol | 🟡 Connecting… | 🔴 Offline — N waiting.
WebSocket retries after 0.5 s, 1 s, 2 s, 4 s, 8 s… (back-off). SSE's `EventSource` retries by itself.

**Group chats (Feature 2)**: a group is just a conversation with `type: 'group'` and more than
2 `members`. The UI shows the sender's name above each bubble, member list (ℹ️),
and a "New group" screen. The server sends one message to every member.

**Encryption (Feature 3)**: tap 🔓 in a chat, type a shared secret (everyone in the chat types the
same one). `key = SHA-512("e2e|chatId|secret")[0..32]`, then
`nacl.secretbox` (XSalsa20-Poly1305) with a new random 24-byte nonce per message.
The server only stores base64 gibberish. Wrong/missing secret → "🔒 Encrypted message".
We use TweetNaCl because the browser's `crypto.subtle` only works on `https://` or `localhost`,
and our phones use `http://192.168.x.x`.

**Peer-to-peer (additional feature)**, in `js/p2p.js`: Settings → ⚡ Peer-to-peer, on BOTH phones.
Open a private chat and the two phones open a **WebRTC data channel** to each other. The server only
relays the introduction (offer / answer / ICE candidates as `signal` frames). After that, messages go
phone → phone (SCTP over DTLS over UDP, reliable and ordered) and the server never sees them.
The header shows **⚡ P2P** and direct messages get a ⚡ next to their time. The other phone's ack
turns the ticks grey ✓✓ immediately, and read receipts go back over the same link. If the link is down,
the message falls back to the server with the same `messageId`, so it is never lost or duplicated.
Direct messages are kept only on the two phones (localStorage), not in the server database.
RTT is recorded as protocol `p2p`, so Settings → Performance compares P2P with WebSocket and SSE.
LAN only (no STUN/TURN). It works between two tabs in mock mode too.

**Voice messages**, in `js/voice.js`: with the message box empty, tap 🎤 → a recording bar (🗑 cancel ·
● timer · ➤ send), up to 2 minutes. The audio (Opus/WebM, or AAC/MP4 on iPhone, 24 kbit/s) travels as
base64 in a normal message (`kind: 'voice'`, `mime`, `durationMs`), so the outbox, ticks, P2P (short notes)
and end-to-end encryption all work unchanged. Each note gets one player that is re-used on every
redraw, so playback doesn't stop when new messages arrive. **Phones only allow the microphone on https
pages**, so the server also serves `https://<laptop-ip>:3443` with a self-signed certificate. On plain
http the 🎤 button explains this and links there.

**Pinned chats**: tap 📌 in a chat's header, or long-press (phone) / right-click (laptop) a chat in the
list. Up to 3 pinned chats stay at the top, most recently pinned first. Pins are per user, saved on the
server (`PUT /api/conversations/:id/pin`) and pushed to your other devices as a `pin` frame.

**Metrics** (Settings): RTT from Send → ack, grouped by protocol / private-vs-group /
encrypted-vs-plain, plus encrypt/decrypt time. "Download CSV" for graphs in the report.

**Security note**: user text is always inserted with `textContent`, never `innerHTML`,
so a message like `<script>` is shown as text and can't run (no XSS).

---

## Testing checklist (what I tested)
- [x] Two users chat in real time (mock: two tabs; live: WebSocket ↔ SSE together)
- [x] Group message reaches all members, sender name shown
- [x] New group appears on the other user's list immediately
- [x] Offline → messages queue (🕓) → sent on reconnect (✓), nothing lost
- [x] Messages sent while you were offline appear after reconnect without refresh
- [x] Same message never appears twice (DB and screen)
- [x] Server restart → phone shows Offline/Connecting → reconnects alone
- [x] Encrypted text stored on server is unreadable; unlocks with the right secret
- [x] `<b>html</b>` in a message shows as plain text
- [x] Phone layout (390px) and laptop layout (1200px)

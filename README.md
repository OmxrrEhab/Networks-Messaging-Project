# Networks-Messaging-Project

A LAN chat system: phones on the same Wi-Fi chat through a server on a laptop, over two
application-layer protocols (WebSocket, and HTTP POST + Server-Sent Events).

| Folder | What |
|---|---|
| [`server/`](server/README.md) | Node.js server: REST API, WebSocket, SSE, SQLite database, UDP-vs-TCP benchmark |
| [`client/`](client/README.md) | Web app for the phone's browser (served by the server) |
| [`mobile/`](mobile/README.md) | Native app (React Native / Expo) using the same server |
| [`docs/`](docs/web-vs-native.md) | Web vs native comparison |

## Quick start

```bash
cd server && npm install && npm start     # Node.js 22.13+
```
Open the printed `http://<laptop-ip>:3000` on every phone on the same Wi-Fi.

## Additional features

| Feature | Where |
|---|---|
| User registration + persistent database (history on any device) | `server/src/db.js`, `client/js/ui/authView.js` |
| Group chats | `client/js/ui/newChatView.js`, server conversations |
| Symmetric end-to-end encryption | `client/js/e2e.js` |
| Web app vs native mobile app | `client/` vs `mobile/`, see `docs/web-vs-native.md` |
| Advanced: UDP vs TCP performance | `server/bench/` |
| Advanced: peer-to-peer (WebRTC) instead of client–server | `client/js/p2p.js` |

Also: voice messages (🎤, on the https address), WhatsApp-style ✓/✓✓/blue ✓✓ receipts, online / last seen, pinned chats (up to 3), light & dark themes,
offline outbox (no message loss) and messageId de-duplication (no duplicates).

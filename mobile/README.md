# Mobile — native app (React Native + Expo)

The **native** half of additional feature 4 (web app vs native mobile app).
It talks to the **same server** (`../server`) with the **same WebSocket protocol** as the web app
(`../client`), so the two can be compared fairly. See [`../docs/web-vs-native.md`](../docs/web-vs-native.md).

React Native draws **real native components** (Android `View`/`TextView`, iOS `UIView`), not a web page.
It's written in JavaScript, so most of the logic mirrors the web app file by file.

## Run it on a phone (no Android Studio needed)

1. Start the chat server on the laptop: `cd server && npm start`. Note the `http://192.168.x.x:3000` it prints.
2. On the laptop:
   ```bash
   cd mobile
   npm install
   npx expo start          # shows a QR code
   ```
3. On the phone, install **Expo Go** (Play Store / App Store). Make sure the phone is on the **same Wi-Fi**,
   then scan the QR code (Android: inside Expo Go; iPhone: with the Camera app).
4. In the app, type the server address (e.g. `192.168.1.5:3000`) and log in or register.
   It's the same accounts and chats as the web app.

Expo Go must support **SDK 58** (the current Play/App Store version does). If the phone can't reach the laptop,
allow Node through the Windows firewall, or try `npx expo start --tunnel`.

## What it does

| Feature | Where |
|---|---|
| Login / register, session saved on the phone | `App.js`, `src/screens/LoginScreen.js` |
| Chat list with unread badges and ticks, "new chat" picker, long-press to pin (📌, max 3) | `src/screens/ChatsScreen.js` |
| Chat: bubbles, ✓ / ✓✓ / blue ✓✓, "online" / "last seen", group sender names | `src/screens/ChatScreen.js` |
| Plays voice messages recorded in the web app | `src/voice.js` (expo-audio + expo-file-system) |
| WebSocket, reconnect back-off, offline outbox (saved), missed-message sync, receipts | `src/connection.js` |
| Light "Ocean calm" / dark "Midnight", following the phone's setting | `src/theme.js` |
| RTT + startup measurements, CSV share | `src/metrics.js`, `src/screens/StatsScreen.js` |

Not in the native app (web-app features): recording voice messages, end-to-end encryption (encrypted messages show as 🔒),
group creation, the SSE protocol and P2P. iPhones may not play voice messages recorded on Android/Chrome (WebM/Opus). Messages and chats made in either app show up in both.

## Checks

```bash
npx expo-doctor                                     # dependency / config check
npx expo export --platform android --output-dir /tmp/out   # compiles the JS bundle
```

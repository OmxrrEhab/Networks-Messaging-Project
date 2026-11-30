# Web application vs native mobile application

Additional feature 4: the same chat client built twice.

| | Web app (`client/`) | Native app (`mobile/`) |
|---|---|---|
| Technology | HTML + CSS + JavaScript modules, no framework | React Native (Expo SDK 58), JavaScript + JSX |
| UI is drawn by | the phone's **browser** (DOM + CSS) | the phone's **own UI toolkit** (Android Views / iOS UIKit) |
| How users get it | open `http://<laptop-ip>:3000`, nothing to install | install Expo Go, scan a QR code (or build an APK with EAS) |
| Updates | reload the page | reload in Expo Go (a store app would need a new release) |
| Server, protocol, data | same server, same `/ws` WebSocket frames, same database | ← identical |
| Storage on the phone | `localStorage` | `AsyncStorage` |
| Background / foreground | `visibilitychange` event | `AppState` events |
| Back button | browser history (`pushState` / `popstate`) | Android `BackHandler` |
| Plain-`http` crypto | TweetNaCl (WebCrypto needs https) | not implemented (encrypted messages show 🔒) |
| Extra features | SSE protocol, P2P (WebRTC), E2E encryption, groups | – |

## What we measure (and how, so the numbers are comparable)

Both apps record the **same metrics in the same way**, and both export the same CSV columns
(`type,at,protocol,chatType,encrypted,ms`), so the two files can be pasted into one spreadsheet.

| Metric | Definition | Web app | Native app |
|---|---|---|---|
| **RTT** | Send pressed → server `ack` received, same phone clock | Settings → Performance (`ws` rows) | 📊 Stats (`native-ws` rows) |
| **Startup** | app start → chat list ready, when opened with a saved login | `performance.now()` at chat list (from navigation start, **includes downloading the page over Wi-Fi**) | from our JS starting (`src/startTime.js`) to chat list (**bundle is already on the phone**) |

> The startup baselines differ on purpose: each measures what that kind of app really costs the user.
> The web app downloads itself every time; the native app is installed. Say this in the report.

### Procedure (fill in the table below)

1. Start `server/` on the laptop. Use **one phone** for both apps, on the same Wi-Fi, close to the router.
2. **Web**: open the page, Settings → Protocol **WebSocket**, Performance → Reset. Send 100 messages in a
   private chat (someone else online). Reload the page 10 times while logged in (startup samples). Download CSV.
3. **Native**: open the app in Expo Go, 📊 → Reset. Send 100 messages in the same chat. Fully close and
   reopen the app 10 times (startup samples). Share CSV.
4. Optional: watch battery / memory with the phone's developer options while each app is open for 5 minutes.

### Results

| Measure | Web app | Native app |
|---|---:|---:|
| RTT average (ms) | | |
| RTT p95 (ms) | | |
| Startup average (ms) | | |
| Startup p95 (ms) | | |
| Install / first-open effort | open a URL | install Expo Go + scan QR |
| Feels (scrolling, keyboard) | | |

## Things to discuss in the report

- **The network part is identical**: same TCP connection, same WebSocket frames, same server. RTT
  differences come from the app side: the JS engine (browser V8 vs Hermes), the UI thread, and React's re-render cost.
- **The UI part is where they differ**: the native app uses real native lists (`FlatList`, recycled rows)
  and native text input. The web app redraws DOM nodes. On a long chat, native scrolling usually stays smoother.
- **Reach vs integration**: the web app works on any phone instantly. The native app can use OS features
  (push notifications, background tasks, contacts) that a page served over plain `http` can't.
- **Cost**: two codebases. Sharing logic (protocol, store) between them is possible because both are JavaScript.

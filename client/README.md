# Browser client

LAN Chat runs in a phone browser with HTML, CSS and JavaScript modules. It supports private and group conversations, WebSocket or HTTP POST + SSE, end-to-end encryption, voice messages, peer-to-peer links, presence, read receipts and pinned chats.

## Run on a laptop and phones

From the repository root, with Node.js 24 or newer:

```powershell
npm.cmd ci
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm.cmd start
```

Open the printed laptop LAN address on phones connected to the same Wi-Fi. Register one account per team member. Use a separate browser profile or private window to demonstrate two accounts on one laptop. Tabs in the same profile and origin share a session cookie. To record voice on a phone, use the server’s HTTPS address with a certificate trusted by the device.

Settings contains the protocol selector, live server counters and local performance samples. Choose HTTP POST + SSE on one device and WebSocket on another to see cross-protocol delivery. Connect using the same scheme and host for a given browser profile to retain the app’s local storage.

## Client behavior

- `app.js` handles authentication and navigation. `api.js` handles account and conversation requests. Both transports attach to the same server account using a same-origin cookie.
- `messaging.js` joins transport frames, catch-up snapshots, the outbox and receipts. `store.js` keeps messages by conversation and ID. `localMessages.js` keeps a local record per outgoing message and direct message, scoped to the account.
- An outgoing message gets a UUID and is saved in browser storage before its first transmission. Failed connections retry with the same ID and payload. A server ACK removes an outbox item once its database write succeeds. Explicit rejection produces a failed-message indicator. When storage is full, the app reports the problem and retains the typed draft.
- The app opens the live stream and requests chat, user and missed-message updates after connecting. Only the completed history response advances its catch-up cursor. The cursor includes changes to old receipts. Live pushes, pending sends and history merge by ID. Reloading begins with cursor zero and reconstructs account history from SQLite.
- Delivery and read receipts are distinct from send ACKs. The server confirms receipt updates. The sender sees two gray ticks when all other members acknowledged delivery and two blue ticks when all other members acknowledged reading.
- Choose **Encryption settings** in a chat and generate a random shared secret. Transfer it outside the app and enter the same value on each device. `e2e.js` derives the 32-byte key from SHA-512 over the conversation ID and secret and uses TweetNaCl XSalsa20-Poly1305 with a fresh 24-byte nonce. Text and voice use the same encryption envelope. The server sees ciphertext, the nonce and routing metadata. Save the prior secret separately if you need to decrypt older messages after rotation. Each browser profile keeps its own active secret in local storage.
- To demonstrate direct messaging, enable **Peer-to-peer** in Settings on both browser clients, open their private chat and wait for the P2P indicator. The server relays WebRTC offers, answers and ICE candidates. An open WebRTC data channel carries messages and receipts directly. The receiving browser records accepted messages locally before acknowledging. If direct delivery fails, the outbox can use the same message ID through the server. A directly acknowledged message stays on the two participating browser profiles and is unavailable to a fresh profile.
- `voice.js` uses MediaRecorder, prefers AAC in MP4 where available, and falls back to browser-supported recording formats. New recordings retain their actual codec or container label. Existing notes keep their original audio bytes.
- `metrics.js` records first-attempt dispatch-to-ACK RTT, crypto time and saved-session page-start time. The acknowledged endpoint differs between relayed and peer-to-peer modes. Settings exports raw samples as CSV and shows means and nearest-rank p95. The browser regression uses a separate equal-endpoint comparison that measures when the recipient’s bubble appears.

The API and frame definitions are in [API-CONTRACT.md](API-CONTRACT.md).

## Verify the browser

Install the optional test dependencies in addition to the root server dependencies. Use an installed Chromium-family browser or install Chromium through Playwright:

```powershell
npm.cmd ci --prefix client/dev
npm.cmd exec --prefix client/dev -- playwright-core install chromium
npm.cmd test --prefix client/dev
```

For an existing Chrome or Chromium install, set `BROWSER_EXECUTABLE` to its absolute executable path and skip the Playwright browser download. The test starts and stops the production server on a temporary loopback port and database. It uses isolated phone-width browser profiles and Chromium’s synthetic microphone. Set `BROWSER_COMPARE_SAMPLES` to an integer from 1 to 100 to change the number of measured rounds per variant.

The refresh and recovery suite uses desktop and iPhone browser profiles. It verifies session, conversation, history and scroll restoration for both protocols. Its WebSocket tests simulate Wi-Fi and foreground events, stalled sockets and missing acknowledgements, and restart the test server. Run it in Chromium with `npm.cmd run test:refresh --prefix client/dev`, or use Playwright WebKit on Windows:

```powershell
npm.cmd exec --prefix client/dev -- playwright-core install webkit
$env:BROWSER_ENGINE = 'webkit'
npm.cmd run test:refresh --prefix client/dev
Remove-Item Env:BROWSER_ENGINE
```

## Retest WebSocket recovery on an iPhone

1. Start the app with `npm.cmd start` and open the printed LAN address in Safari. Select **WebSocket**. Open the same conversation on a second device under a different account.
2. While inside the conversation, turn Wi-Fi off, send a message from each device, then restore Wi-Fi and return to Safari. Time how long it takes the status to become **Online** after Safari is visible and Wi-Fi is available. Leave the original page open. Check that the same conversation stays open and that each message appears once. Repeat from the chat list and watch the new preview without opening the chat.
3. Lock the iPhone for about 5 seconds, then for at least 60 seconds. Repeat by switching to another app and back. After each return, leave Safari on the same screen and have the other device send a message.
4. Stop and restart the server with the same database. Confirm that queued messages arrive once in order after recovery. Refresh an open conversation to check that its history and position are restored, then switch to **HTTP POST + SSE** and repeat the network interruption.

The app starts SSE after two failed fresh WebSocket attempts. If both upgrades reach the 10-second deadline in visible Safari, allow about 21 seconds plus the time to open the SSE stream. **Online · HTTP POST + SSE (WebSocket retrying)** means the alternate stream is carrying messages. Keep the page open and see whether it returns to **Online · WebSocket** while the same conversation is open.

Add `?transportDebug=1` to the URL before reproducing a slow connection. In Safari Web Inspector, the `[chat transport]` events show each attempt’s number, time to open and verify, and failure or cancellation reason. If the problem recurs, capture those events and the iOS version and note whether the page uses HTTP or HTTPS.

To rehearse the V1 cleanup check, keep an observing account's Settings open and let two other phones exchange numbered messages. Put one authenticated WebSocket phone in airplane mode and continue exchanging messages between the two online participants. Watch **Open connections** and **Online users** on the observing device. With distinct accounts and one connection on the disconnected phone, both counts should decrease by one. The server's WebSocket check runs every three seconds, and Settings polls every two seconds. Repeat with a graceful SSE tab close. A silent SSE radio interruption relies on TCP close or stalled-write detection and can take longer.

The browser mock is available through `/?mock=1` or by serving the client folder independently with a static development server. It uses named sample accounts such as `ali` and `sara`, each with password `1234`. Playwright starts the main server and exercises its actual SQLite and network paths.

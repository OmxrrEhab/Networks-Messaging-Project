# Native LAN Chat

The Android and iOS client uses React Native and Expo SDK 58. It shares the production server, accounts, histories, and WebSocket message frames with the mobile web client. The native and browser clients can exchange direct and group messages, including encrypted text. The browser also provides HTTP POST/SSE and WebRTC modes.

## Run on a phone

1. Use Node.js 24 or newer. From the repository root, install the server dependencies and start the production app as described in the [root README](../README.md). Keep the LAN server running.
2. On the laptop, start the native development server.

   ```powershell
   cd mobile
   npm ci
   npm start
   ```

3. Connect the phone and laptop to the same Wi-Fi. Use an [Expo Go build compatible with SDK 58](https://expo.dev/go) and open the QR code printed by Expo. Scan it in Expo Go on Android or from Camera on iOS.
4. Enter the laptop address printed by the **chat server**, such as `192.168.1.5:3000`, and register or sign in. Enter the server address and port from the chat-server output. Expo's Metro address is only for loading the client bundle.
5. If the local development connection fails, permit Node on the laptop's private network and confirm the Wi-Fi allows devices to communicate. An Expo tunnel changes only how the app bundle reaches the phone. The phone still needs to reach the chat server over the LAN.

A trusted `https://` address uses WSS for the socket. The phone must trust the certificate and its address must match the certificate. A self-signed certificate that Safari lets you open may still fail in Expo Go. Verify the chosen address and trust configuration before grading. Native microphone access uses the OS permission dialog. [Expo Audio](https://docs.expo.dev/versions/v58.0.0/sdk/audio/)

For a locally installed development build, install the Android toolchain and run `npx.cmd expo run:android --device` from `mobile/` on Windows. With Xcode on macOS, run `npx expo run:ios --device`. Use the trusted HTTPS server address for the device rehearsal. The bundle exports below only check compilation of the JavaScript bundle.

## Demo paths

| Task | Action |
| --- | --- |
| Private chat | Open the new-chat picker, choose a person, and send a message. |
| Group | Open the picker, tap **New group**, name it, and select two or more people. |
| Symmetric encryption | Open a chat's lock button. Enter the same strong shared secret on each participating device, including browser clients. Send a text and check that both clients can unlock it. |
| Voice | Tap the microphone and allow access. The recording bar shows a red indicator and elapsed time. Tap the trash to discard the clip or the purple send arrow to send it. Native records AAC in M4A. On iOS the player allows silent-mode playback and tries a local WebKit decoder for legacy browser formats such as WebM/Opus. The device must support the clip's codec in its platform player or WebKit. |
| Reliability | Leave the native app open, turn Wi-Fi off, and send a message. While native is offline, send it another message from the browser. Restore Wi-Fi and check both arrive once without refreshing. |
| Device restart | Queue a message offline, close the app, turn Wi-Fi on, and reopen it with the saved session. Check that the outgoing message reaches the other device once. |
| Performance | Open the chart button for native RTT, saved-session startup, live server statistics, and CSV sharing. Server statistics refresh roughly every three seconds while the screen is open. |

The client keeps a per-server/account outbox. It writes the wire payload before the first send, reuses its ID until server acknowledgement, and retrieves stored chat history after opening or reconnecting. On first launch after process exit, the app checks the saved session against the server before showing chats. The session token and shared secrets use the phone's [SecureStore](https://docs.expo.dev/versions/v58.0.0/sdk/securestore/), while the outbox uses AsyncStorage.

## Retest recording on an iPhone

1. Open the same conversation in Expo Go and on a browser signed in as another account. In Expo Go, type a draft and start a recording. Confirm the recording bar replaces the normal composer and that its timer advances. Tap the trash. Check that the composer returns with the draft and that neither client shows a new voice note.
2. Record again, then tap the purple send arrow quickly twice. Check that the composer returns and that one voice note appears on each client and remains in history after reopening the conversation.
3. Play the note in the browser and send a browser recording back. Play it on the iPhone with silent mode enabled. Repeat with the same encryption secret configured on both clients.
4. Let a recording reach the 60-second limit. Check that the finished clip stays in the composer with send and cancel available. Discard it and confirm the microphone can start another take.

## Verification and comparison

From the repository root, install the production server and native dependencies before running the checks.

```powershell
npm ci
cd mobile
npm ci
npm test
npx expo-doctor
npx expo export --platform android --output-dir dist/android
npx expo export --platform ios --output-dir dist/ios
```

The tests use real HTTP and WebSocket connections, the production server, and a temporary SQLite database. Node substitutes for the phone's AppState, device storage, and random-number interfaces. Android and iOS export checks build the JavaScript bundles. The demo paths above exercise device UI, Wi-Fi, microphone permissions, codecs, and background transitions on physical phones.

Use the [web and native comparison procedure](../docs/web-vs-native.md) to collect on-device data. Compare the first WebSocket dispatch to the first server acknowledgement for the same private-chat workload. Compare startup separately because browser navigation and installed native JavaScript have different starting points. Share the native samples as CSV text from the Performance screen.

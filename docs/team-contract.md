# Team integration contract

All clients connect to the production Node server in `server/src/server.js`. It owns the HTTP API, WebSocket endpoint, SSE streams, static browser files, and TLS. The production database code is in `server/src/db.js`. Install root dependencies and run `npm start` from the repository root. [Setup](../README.md) · [Live wire and REST contract](../client/API-CONTRACT.md)

| Work area | Modules | Handoff |
| --- | --- | --- |
| A · User interfaces | `client/`, `mobile/` | Browser and native views, offline outbox and cursor handling, protocol selection, encryption UI, metrics exports |
| B · Networking | `server/src/server.js`, `tools/`, `test/` | LAN listener, TLS, both application-layer protocols, routing, stream lifecycle, measurements and direct peer experiments |
| C · Accounts and storage | `server/src/db.js`, `server/test/`, endpoint crypto integration | Account/session lifecycle, directory, group authorization, durable messages, receipts and verification of crypto compatibility |

## Shared invariants

- The live server sends and receives typed JSON frames. WebSocket uses a bidirectional socket. The HTTP mode sends commands with POST and receives SSE `data:` frames. Both use the same account, conversation, message and receipt identifiers.
- The browser uses its same-origin session cookie. Native and controlled Node clients set `Authorization: Bearer` on HTTP requests and WS upgrades. Create sessions with the authentication endpoints and never include tokens in URLs.
- Derive sender identity from the session and verify membership before reading or writing. Group creation supplies a name and registered members. The creator is included.
- Persist each outgoing message with its client-generated ID and exact payload before trying to send. Server acceptance follows a SQLite write. Retry only an ambiguous submission and keep the same ID, destination and encrypted bytes.
- Use `serverTime` and `receiptTime` for order and catch-up, and use the ID for merging. Start catch-up from the last synchronized cursor, even if a newer live frame arrived before the query returned.
- An acceptance acknowledgement, recipient delivery, read receipt and P2P acknowledgement have different meanings. Preserve these distinctions in the UI and in measurements.
- Share symmetric chat keys out of band. Both clients use the same encrypted payload format. The server stores ciphertext and nonce as opaque message fields. A network/session certificate addresses a separate trust boundary.

The earlier versioned server in root `server.js` and `server/{create-server,protocol,mailbox,messaging-service,connections,metrics}.js` runs independent fixture commands via `npm run demo`. Its `/api/v1` schemas and fixture IDs are independent of production accounts. [Fixture evidence](verification.md)

Update the wire contract and affected tests together when changing a shared frame, endpoint, session or schema. Follow the [GitHub workflow](workflow.md) for team review and publishing.

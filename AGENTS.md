# Working on Splince

Everything needed to continue without knowing the project's history.

## Map

| Path | What |
| --- | --- |
| `shared/protocol.ts` | The complete client/server contract. Start here. |
| `server/src` | Node server without framework or build step. `ops.ts` holds every operation, `groups.ts` the event log. |
| `crates/mls` | Rust: a thin wrapper around OpenMLS, compiled to `web/src/core/mls/pkg` (committed). |
| `web/src/core` | The client engine. No DOM, so it also runs in the service worker and in tests. |
| `web/src/lib` | What the interface needs from the browser: session, state (`app.svelte.ts`), voice, media, notifications, texts. |
| `web/src/ui` | Svelte 5 components. `Root.svelte` is the shell. |
| `web/src/sw.ts` | Service worker: offline use and push. |
| `desktop`, `android` | Shells around the client. |
| `splincectl`, `docker-compose.yml`, `deploy` | Operating a server with Docker; `deploy/pm2.sh` does the same with PM2. |

Background: [architecture](docs/architecture.md), [security](docs/security.md), [design](docs/design.md),
[moving parts to Rust](docs/rust.md).

## Commands

`npm run dev`, `npm run check`, `npm test`, `npm run build`, `npm run test:e2e` (needs a build first), `npm run build:mls`
(needs Rust with `wasm32-unknown-unknown` and `wasm-bindgen-cli` in the version of `crates/mls/Cargo.toml`),
`node scripts/icons.ts` after changing the mark.

## Rules that are easy to break

1. **The server stays blind.** Nothing readable may reach it. New content goes into `Content` in `web/src/core/model.ts`,
   not into the protocol. The test "the server never sees plaintext" guards this.
2. **The client does not trust the server.** Membership and settings changes are judged in `policy.ts` on every device.
   A new kind of change needs a rule there and a test with a manipulated client.
3. **All writes of the engine go through `#step`**: one lock across tabs and the service worker, one database transaction.
   MLS keys are used once, so ciphertext is stored in the outbox before it is sent and a retry sends the same bytes.
4. **Received values are hostile.** Decrypted content is checked in `content.ts`, once; new fields need a check there.
   Never let one bad item stop a sync; `web/test/hostile.test.ts` tries this. Never build HTML from them; Svelte's `{@html}` is not used.
5. **No requests to third parties**, no telemetry, no logging of addresses or ids on the server.
6. **Changes to the wire format or stored records must stay compatible** with clients that have not been updated.
   Database schemas change through the numbered migrations in `server/src/db.ts` and `web/src/core/db.ts`.
7. **Texts** live in `web/src/lib/strings.ts`, English and Turkish side by side: short, plain, no exclamation marks,
   nothing promised that the platform does not guarantee.
8. **Colours, type and spacing** come from `web/src/styles/maltasphere.css` and nowhere else.

## Where new things go

- *Channels or communities*: a list of group ids shared in a parent group's settings. The server needs nothing new.
- *A new operation*: type in `shared/protocol.ts`, handler in `server/src/ops.ts`, a call through `Network.call`.
- *A new setting*: `Preferences` in `model.ts` if it follows the person, `LocalSettings` in `app.svelte.ts` if it belongs to the device.

## Releases

Describe the version for users in `web/src/lib/releases.ts`, in both languages; the app shows it once after the update and
keeps it under About. Set its `date` on the day of the release.
Raise `version` in `web/package.json` (names the offline cache) and in the other `package.json` files, then push a tag such as `v1.1.0`.
The release workflow publishes the container image and the apps.

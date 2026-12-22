# Moving parts to Rust

Not needed today. This is the plan if it becomes worthwhile, written so that it can be carried out without other context.

## What is worth moving

| Part | Now | Gain | Effort |
| --- | --- | --- | --- |
| Cryptography | already Rust (OpenMLS) | | |
| Desktop shell | Electron | Installer and memory use shrink considerably, as the system's web view is used | Small: about 400 lines |
| Server | Node | Less memory, one binary. **Not** noticeably faster at this scale: a load test showed that durable disk writes are the limit, not the language | Medium: about 2,000 lines |
| Interface | Svelte | None. It would still have to run in browsers | Do not |

Measure before starting: memory of the container, and `node server/test/load.ts` on the target machine.

## Desktop shell with Tauri

The client talks to the shell only through `desktop/bridge.d.ts`. Implement exactly that interface and the client does not change.

1. Create the Tauri app with `web/dist` as its content, and set the content security policy from `desktop/main.js`.
2. Provide `window.splinceDesktop` with Tauri commands: badge, theme, content protection, focus, login item, `splince://` links,
   updates, and secrets in the system's key store.
3. The origin changes. Allow the new one next to `DESKTOP_ORIGIN` in `server/src/http.ts`.
4. Test calls in WebView2 and WKWebView first. **WebKitGTK on Linux has had unreliable WebRTC**; keep Electron there if calls fail.
5. Local data lives in the web view's storage and does not carry over. Users link the new app as a device or restore a backup.
   Say so in the release notes, and do not reuse the update channel of the Electron app.

## Server

The contract is `shared/protocol.ts`; the behaviour is defined by the tests.

1. Keep the database schema and file layout, so that existing data can be used and going back stays possible.
2. Start with the tests: `server/test/harness.ts` starts the server in-process. Give it a mode that starts a program by
   environment variable and talks to it by HTTP and WebSocket. Run it against the Node server until everything passes.
3. Port in the order of the dependencies: configuration, database, identity and tokens, groups, operations, realtime, push, files, static files.
   Suitable crates: `axum`, `rusqlite`, `ed25519-dalek`, `web-push`.
4. Details that are easy to lose: gapless event numbers per group, compare-and-swap of commits, idempotent nonces, strict origin check,
   private addresses refused for push endpoints, no addresses in logs, all settings of `.env.example`.
5. Done means: the server tests, the client engine tests (`web/test`) and the browser tests (`web/e2e`) pass unchanged against it.
   Then replace the last stage of the `Dockerfile`; `splincectl` and the volume stay the same.

Elixir would work the same way, but its strength, very many connections across several machines, is not a problem Splince has.

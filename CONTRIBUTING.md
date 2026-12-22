# Contributing

Read [AGENTS.md](AGENTS.md) first; it is short and applies to everyone.

- One change per pull request, with a test when behaviour changes. `npm run check`, `npm test` and `npm run test:e2e` must pass.
- Changes to anything under `web/src/core`, `crates/mls` or `shared/protocol.ts` need a sentence on what they mean for
  the promises in [docs/security.md](docs/security.md).
- No analytics, remote fonts, link previews or other requests to third parties.
- Contributions are licensed under AGPL-3.0-or-later.

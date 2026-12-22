# Desktop app

An Electron shell around `web/dist`. The client is part of the app, never loaded from a server; on first start it asks for the server's address.
`main.js` is the shell, `preload.cjs` exposes exactly what `bridge.d.ts` describes.

```sh
npm run build                    # the client
npm start -w desktop             # run it
npm run dist -w desktop          # installers for the current system, in desktop/dist
```

Releases are built by GitHub when a version tag is pushed. Without certificates Windows and macOS warn on first start, and
macOS does not update by itself. The names of the certificate settings are in `.github/workflows/release.yml`.

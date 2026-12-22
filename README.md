# Splince

Open the browser, start talking. An end-to-end encrypted messenger with no phone number, no email, no ads and no
tracking, which you can run on your own server in a few minutes.

[Türkçe rehber](docs/rehber.md) · [Self-hosting](docs/self-hosting.md) · [Security](docs/security.md) · [Architecture](docs/architecture.md)

![A conversation](docs/images/chat.png)

## What it does

- **Identity in seconds.** Choose a name. Twelve words bring everything back on a new device.
- **Messages** in direct chats and groups: replies, edits, reactions, deletion for everyone, disappearing messages,
  typing, delivery and read states, forwarding, and mentions in groups.
- **Photos, videos and voice messages that open once.** The app deletes them after that; nobody can prevent a photo of
  the screen.
- **You decide who can write to you**: everyone, people in your groups or only your contacts.
- **Photos, videos, files and voice messages**, encrypted before they leave the device.
- **Voice calls and voice rooms** for up to ten people, connected directly between the participants.
- **Several devices**, linked with a QR code, each with its own keys. Signing one out removes it from every chat.
- **Notifications while closed** that carry no content: the device fetches and decrypts the message itself.
- **App lock, encrypted backups**, and a held button that erases the device or destroys the identity.
- Runs in the browser and as an installed web app; [desktop](desktop) and [Android](android) apps wrap the same client.
  English and Turkish, light and dark.

## Run it

You need a Linux machine with Docker and a domain. With Cloudflare Tunnel no port has to be opened:

```sh
git clone https://github.com/maltaali/splince.git
cd splince
./splincectl setup
```

The [self-hosting guide](docs/self-hosting.md) explains each step. Later, `git pull && ./splincectl update` is the whole update.

## Develop

Node 24 or newer. The compiled cryptography module is part of the repository, so Rust is only needed to change it.

```sh
npm install
npm run dev         # server and client with hot reload on http://localhost:5173
npm run check       # types
npm test            # server, and the client engine against a real server
npm run build && npx -w web playwright install chromium && npm run test:e2e
```

[AGENTS.md](AGENTS.md) is the place to start, for people and for AI agents.

## Honest limits

- The server cannot read or forge messages. It does see which accounts exchange data, when, how much, and from which IP address.
- A web app trusts the server that delivers it. The desktop app does not load its code from the server.
- Without a relay, participants in a call learn each other's IP address.
- iOS pauses web apps in the background. Notifications arrive, but a call can stop when you leave the app.
- Nobody can force another device to forget. Deletion for everyone and disappearing messages work in Splince apps.
- Splince has not been audited by an independent party. See [Security](docs/security.md).

## License

[AGPL-3.0-or-later](LICENSE). A [maltasphere](https://maltasphere.com) project.

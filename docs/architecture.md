# Architecture

```mermaid
flowchart LR
  subgraph device [Every device]
    UI[Interface] --> Engine
    SW[Service worker] --> Engine
    Engine --> MLS[OpenMLS, WebAssembly]
    Engine --> DB[(IndexedDB, encrypted)]
  end
  Engine <-->|ciphertext| Server
  Server --> SQLite[(SQLite and files)]
  Server -->|empty push| Push[Push service] --> SW
  UI <-->|WebRTC audio| Other[Other devices]
```

## One protocol for everything

Every conversation is an [MLS](https://www.rfc-editor.org/rfc/rfc9420) group: direct chats, groups, and "Note to self".
Every device is a member of its own. This makes multi-device, forward secrecy and recovery after a compromise the same
mechanism everywhere instead of special cases.

Cipher suite: `MLS_128_DHKEMX25519_CHACHA20POLY1305_SHA256_Ed25519`.

## Identity

Twelve words are 128 random bits. They derive the Ed25519 **account key**; its hash, written as 25 characters, is the
**Splince ID**. An ID therefore proves its own key and no directory has to be trusted. Each device creates its own key,
which the account key certifies. Clients check this certificate for every member of every group.

## The server: an ordered log

For each group the server keeps a log of numbered, opaque events.

- A message is appended. A **commit** (change of members, settings or keys) names the previous commit; if another one was
  faster the server refuses it, and the client applies the winner and tries again. This order is what MLS needs from a server.
- Each device has a cursor per group. `sync` returns what follows it, `ack` moves it. Events older than the retention
  period, or received by all, are deleted.
- **Welcomes** for new members wait in an inbox. **Group info**, encrypted with a key only members have, lets a person's
  linked or recovered device join by itself.
- The **vault** is one encrypted map per account: contacts, groups, preferences. Devices merge it entry by entry; the newer wins.
- Files are padded, encrypted with a key of their own, and uploaded in parts. The key travels inside the message.

## The client engine

`Engine` (`web/src/core/engine.ts`) turns the log into chats. Every change runs as a step: it takes a lock shared by all tabs
and the service worker, loads what it needs, and commits all results in one transaction. A crash leaves either the old or
the new state.

Sending: the message is stored, encrypted, and the ciphertext written to the outbox before anything is sent. If the
connection breaks, the same bytes are sent again and the server recognises them by their nonce.

Delivery and read states are watermarks ("read up to event 41"), sent as ordinary encrypted messages.

If a device can no longer follow a group, it is marked broken and rejoins with an external commit.

Typing and call signalling are **ephemeral**: encrypted with a key exported from the MLS epoch, signed by the device,
relayed to connected members and never stored.

## Calls

A voice room belongs to a group; the server only knows which devices are in it. Every pair connects directly with WebRTC.
The fingerprints that protect the audio are exchanged in ephemeral frames, so the server cannot place itself in between.
Everyone sends to everyone, which limits a room to ten people. A larger room would need a forwarding server and
encryption of each audio frame.

A direct call is the same room, plus a message that rings.

## Notifications

A push has no content. The service worker wakes, runs the same engine, decrypts, and shows what the user allowed. If the
app is locked it cannot decrypt and shows only "New message".

## Updates

The client is versioned with the server. The service worker stores a complete version and switches when the user agrees or
on the next start. The desktop app updates itself from the GitHub releases.

## Choices

| Choice | Instead of | Why |
| --- | --- | --- |
| MLS | Signal protocol | A standard with one mechanism for groups and devices, and a maintained implementation |
| SQLite | PostgreSQL | One file, no administration. The limit is durable writes, far above what a private server needs |
| Node without framework | Rust, Elixir | Shares the protocol file with the client. See [rust.md](rust.md) |
| Electron | Tauri | The same WebRTC engine on every system. See [rust.md](rust.md) |
| Trusted Web Activity | WebView | Web push without Google keys, and the browser's own sandbox |

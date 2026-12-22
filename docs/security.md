# Security and privacy

What Splince promises, how, and where the promises end. Splince uses reviewed building blocks (OpenMLS, WebCrypto, noble),
but **the application itself has not been audited by an independent party**. If your safety depends on it, use something that has.

## What the server cannot do

- **Read content.** Messages, names, pictures, group names, contacts and call signalling are encrypted on the devices.
- **Add itself or others to a chat.** IDs are hashes of keys, every device is certified by its account, and every client
  checks every change of members against the rules in [`policy.ts`](../web/src/core/policy.ts).
- **Listen to calls.** The keys of a call are confirmed in frames signed by the devices.
- **Forge or alter messages.** Each is signed by the sending device within MLS.

Keys change with every membership change and at regular intervals, so a stolen key does not open earlier messages, and
stops opening later ones once the device has renewed it.

## What the server does see

Which devices belong to which account, which devices share a group, when and roughly how much is sent, who is in a voice room, and IP
addresses while connected. Splince writes no addresses or ids to its log. A reverse proxy or Cloudflare in front has its own view:
it sees IP addresses and times, not content.

Messages are deleted from the server once every device has them, or after `RETENTION_DAYS`; files after the same period.

## Where the promises end

- **The web app trusts the server that delivers it.** Whoever controls the server could deliver a changed app. The desktop app
  contains its own code and is the better choice when you do not run the server yourself.
- **The twelve words are the identity.** Whoever has them can write as you and join your chats. There is no way to change them; destroy the
  identity and create a new one.
- **An unlocked device is open.** Without the app lock, the key lies next to the data in the browser (in the system's key store on desktop).
  With the lock, data is only as safe as the passphrase. Message times and sizes stay visible in the browser's database, contacts and chats do not.
- **Deletion for everyone and disappearing messages** depend on the other person's app. A screenshot or a changed app keeps them.
- **Calls reveal IP addresses** to the other participants, unless "Hide IP address in calls" is on, which needs a relay. Finding a
  direct path asks a STUN server, by default Cloudflare's; `STUN_URLS` changes it.
- **Group members have some power to disturb.** Members can stop the server from delivering to others and force them to rejoin. They cannot add,
  remove or impersonate people in the group itself. Remove whoever does it.
- **Former members and group information.** The member list and settings the server stores for rejoining stay encrypted with
  the same key after somebody leaves. A former member who also controls the server could read them, but no messages.
  Create a new group if that matters.
- **Order and delay.** The server can hold messages back or refuse service.
- **Pictures and videos are cleaned, files are not.** Pictures are re-encoded and MP4 and MOV videos lose place, device and time.
  Anything sent as a file, and formats the browser cannot open, is sent unchanged.
- **Push services** (Google, Apple, Mozilla) learn that a device was woken and when. The push contains nothing else.
- **Open registration** lets strangers use the server. [Limits](self-hosting.md#open-registration) keep them from filling the disk, but somebody
  determined can still use up the room meant for new accounts. Choose invitation codes for a private server.

## For operators

- Backups contain `.env` with the relay and tunnel secrets, and are not encrypted. Store copies accordingly.
- Images follow their latest version. Pin digests in `docker-compose.yml` if you prefer to review each one.
- Desktop builds are only signed if you add certificates, see [desktop](../desktop). The updater then relies on GitHub alone.

## How it was checked

Automated tests cover forged certificates, replayed and foreign tokens, a manipulated client in a group, malformed content, unreadable
invitations, a restored server, and that nothing readable reaches the server. A review by an AI agent before the first release found
15 points; those not fixed are the ones described above.

Report problems as described in [SECURITY.md](../SECURITY.md).

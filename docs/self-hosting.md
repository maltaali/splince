# Self-hosting Splince

A Splince server stores encrypted messages until they are delivered and serves the web app. It is one
container with one data volume and runs well on a small machine or a Raspberry Pi (64-bit).

## Quick start

You need:

- a Linux machine with [Docker Engine](https://docs.docker.com/engine/install/) and the Compose plugin
- a domain that uses Cloudflare (the free plan is enough), or [your own reverse proxy](#without-cloudflare)

### 1. Create the tunnel

The tunnel connects your machine to Cloudflare from the inside. You do not open any port.

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/), go to **Networking > Tunnels** and select **Create Tunnel**.
2. Enter a name, such as `splince`, and select **Create Tunnel**.
3. Cloudflare shows an install command that contains a long token starting with `eyJ`. Copy it. Do not run it:
   Splince starts the connector itself.

### 2. Start the server

```sh
git clone https://github.com/maltaali/splince.git
cd splince
./splincectl setup
```

Answer the questions and paste the token (or the whole command) when asked. Setup writes the settings to
`.env`, starts the server and prints an invite code if you chose invite-only registration.

### 3. Publish the address

1. Back in **Networking > Tunnels**, select your tunnel. It should now be **Healthy**.
2. Under **Routes**, select **Add route**, then **Published application**.
3. Enter the subdomain and select your domain, for example `splince` and `example.com`.
4. For **Service URL**, enter `http://splince:8080`. Use this exact name: it is the container's name inside Docker.
5. Select **Add route**. Cloudflare creates the DNS record.

If your account still shows the older Zero Trust dashboard, the same setting is called *Public Hostname*.

### 4. Turn off features that change pages

Some Cloudflare features rewrite HTML or add tracking. Splince asks Cloudflare not to do that and its security
policy blocks foreign scripts, but an encrypted messenger should be delivered exactly as published. Turn these off
for your domain, or for the Splince host name only with a Configuration Rule:

| Feature | Where |
| --- | --- |
| Web Analytics (automatic setup adds a tracking script) | **Web Analytics > Manage site > Disable** |
| Rocket Loader | **Speed > Settings > Content Optimization** |
| Email Address Obfuscation | **Security > Settings** |

Also make sure that **Network > WebSockets** is on, and do not put a Cloudflare Access policy or a challenge in
front of the server: the apps could not connect.

### 5. Check

```sh
./splincectl doctor
```

It tests the public address, live connections and whether the page arrives unmodified, and tells you what to
fix. Then open your address and create the first account.

## Without Docker: PM2

For a machine that already runs its apps with [PM2](https://pm2.keymetrics.io/). You need Node.js 24 or newer.

```sh
git clone https://github.com/maltaali/splince.git
cd splince
deploy/pm2.sh setup
```

Then route your domain to `http://localhost:8080`, or the port you chose, in your tunnel or reverse proxy. For a proxy other than Cloudflare,
set `TRUST_PROXY=forwarded` in `.env`. Data is in `data/`. `deploy/pm2.sh update`, `backup` and `restore` replace the commands of
`splincectl`, and archives work with both, except encrypted ones. For a nightly copy in another place, see
[Encrypted backups to another place](#encrypted-backups-to-another-place-pm2). After editing `.env`, run `deploy/pm2.sh setup` again; it asks nothing twice.

If other apps need an older Node.js, install a second version and put `SPLINCE_NODE=/path/to/node` in front of the commands. `npm`
must then come from that version too. Never start more than one instance: connections live in the memory of the process.
PM2 gives you less isolation than the container, which cannot write anywhere but its data volume.

## Settings

All settings are in `.env`, with a comment for each. Apply changes with `./splincectl start`. You can also run
`./splincectl setup` again; it keeps your existing secrets.

### Who may register

`REGISTRATION` decides who can create an account:

- `invite`: only people who enter the `INVITE_CODE`. Recommended for families, teams and friends.
- `open`: anyone who knows the address.
  See [open registration](#open-registration) first.
- `closed`: nobody. Existing accounts keep working and can still add devices.

To replace a code that has spread too far, change `INVITE_CODE` and run `./splincectl start`.

### Open registration

Anyone can then make any number of accounts, so Splince limits what each can take:

| | Limit |
| --- | --- |
| New accounts | 10 per address, then one every ten minutes; 300 on the whole server, then one every two minutes |
| Files | One account gets a twentieth of `STORAGE_LIMIT_GB`, and the same again over `RETENTION_DAYS` |
| Accounts younger than three days | A tenth of that, and only while less than half of the space is used |

Raise `STORAGE_LIMIT_GB` if people run into the second one. Two settings matter if other things run on the same machine:
`MIN_FREE_GB` is the disk space Splince never touches, `FILE_RATE_MBIT` is the most that file transfers may use of your connection.

`./splincectl close "<Splince ID>"` (with PM2 `deploy/pm2.sh close`) deletes an account and keeps that identity out. Nothing stops the same person
from making another one. Messages and files already sent expire as usual.

These limits make abuse slow and keep it from harming the machine; they do not make it impossible. Somebody with many
addresses can still use up the room for new accounts. You also cannot see what is being shared. Find out what the law where you live
expects from people who run a public service.

## Calls

Calls travel directly between the participants, encrypted, and not through your server. Cloudflare Tunnel cannot
carry them, as it only transports web traffic. Usually two devices find a direct path using a STUN server, which only
tells them their public address. On some mobile and company networks this fails and the call needs a relay (TURN).
A relay forwards encrypted packets; it cannot listen.

| | No relay | Cloudflare Realtime TURN | Your own coturn |
| --- | --- | --- | --- |
| Open ports | none | none | 3478 TCP and UDP, 49160-49400 UDP |
| Cost | none | 1,000 GB a month free, then $0.05 per GB | your bandwidth |
| Who sees the IP addresses of participants | the other participants | also Cloudflare | also your server |
| Calls on restrictive networks | often fail | work, also over port 443 | work unless the network blocks port 3478 |

The option in the app to hide your IP address from other participants needs a relay as well.

**Cloudflare:** create a TURN key in the dashboard under **Realtime**. Run `./splincectl setup`, choose
`cloudflare`, and enter the key's ID and its API token.

**coturn:** run `./splincectl setup` and choose `coturn`. Then

1. create a DNS record such as `turn.example.com` that points to your public IP address, with the proxy
   status **DNS only**. This makes the address of your machine public.
2. forward the ports from the table to the machine, in the router and in the firewall.

The bundled configuration only accepts short-lived credentials issued by your Splince server and refuses to connect
to private networks. If the relay runs behind a router, two participants who both use it need a router that supports
NAT loopback.

## Notifications

Notifications use the standard web push of the browser. They contain no message text or names; the app fetches and
decrypts the message itself. The server generates its push keys on first start.

- The server must be reachable over HTTPS.
- On iPhone and iPad, notifications need iOS 16.4 or newer and the app on the Home Screen: open the site in Safari,
  tap **Share > Add to Home Screen**, open Splince from there and allow notifications.
- On Android, install the app from the browser menu, or build the [Android app](../android/README.md).
- The server needs outgoing HTTPS access to the push services of Google, Mozilla, Apple and Microsoft.

## Updates

```sh
git pull
./splincectl update
```

This writes a backup, downloads the new version, restarts and waits until the server is healthy. If the new version
does not start, it prints the steps to return to the previous one. To run code from this folder instead of the published
image, use `./splincectl update --build`.

## Backup and restore

```sh
./splincectl backup                 # to ./backups
./splincectl backup /mnt/usb        # to another folder
./splincectl restore backups/splince-20260101-033000.tar.gz
```

An archive contains the database, uploaded files, push keys and `.env` with its secrets, unencrypted. It can be created while the server is running.
The newest 14 archives in a folder are kept (`BACKUP_KEEP`). Messages inside are encrypted, but the archive also
contains your server's secrets and shows which accounts share a group, so store copies safely.

For a nightly backup with systemd, with Splince in `/opt/splince`:

```sh
sudo cp deploy/splince-backup.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now splince-backup.timer
```

To move to another machine, install Docker, clone the repository, copy an archive over and run
`./splincectl restore <file>`. Settings are restored too if there is no `.env` yet. Stop the old server first.

### Encrypted backups to another place (PM2)

`deploy/pm2.sh offsite` saves an encrypted copy every night at 03:30, to a folder on another disk or to any storage that
[rclone](https://rclone.org/) supports. It needs `gpg`, `cron` and, for a remote, rclone with that remote already created by `rclone config`.

```sh
deploy/pm2.sh offsite /mnt/usb/splince      # a folder that exists, on another disk
deploy/pm2.sh offsite mydrive:splince       # or an rclone remote
deploy/pm2.sh offsite status                # target, last success, last error
deploy/pm2.sh offsite run                   # save one now
deploy/pm2.sh offsite off                   # stop; the key and all backups stay
```

The first command creates a key in `.backup-key`, shows it once and saves a first backup. The nightly run is added to your crontab only
if that worked. **Write the key down and keep it somewhere other than the server.** If the server is lost and the key with it, nobody can
open the backups. The key and the storage account belong to you, the owner of the server; Splince has no copy of either.

Give the backups a folder of their own. The newest 14 are kept (`BACKUP_KEEP`) and other files are left alone. Uploaded files are not
included, because they are temporary and can be large; after a restore, files that were not downloaded yet are missing. Set
`BACKUP_FILES=yes` in `.env` to include them. Each backup is read back once to check it, so a remote sees it uploaded and downloaded.

If the disk is not mounted, nothing is written and `status` shows the error. Nobody is notified, so look at `status` now and then.

To restore, copy the file to the server, for a remote with `rclone copy mydrive:splince/<file> .`, then run
`deploy/pm2.sh restore <file>`. It uses `.backup-key` if that opens the file and asks for the key otherwise. `splincectl` cannot read
these files; decrypt them first with `gpg --output backup.tar.gz --decrypt <file>`.

The server's backup cannot restore a user's account: keys exist only on the users' devices and in their recovery phrase.

## Without Cloudflare

Leave the tunnel token empty during setup. The server then listens on `127.0.0.1:8080` and expects a reverse proxy that
provides HTTPS, supports WebSockets, keeps the `Host` header and sets `X-Forwarded-For`. With
[Caddy](https://caddyserver.com/) on the same machine and ports 80 and 443 open, this is the whole configuration:

```caddyfile
splince.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

Setup selects `TRUST_PROXY=forwarded` for this case. The value must match your proxy. Otherwise all visitors share one
rate limit, or can evade it. For nginx, allow request bodies of at least 10 MB (`client_max_body_size`) and pass the
`Upgrade` and `Connection` headers.

## Troubleshooting

Start with `./splincectl doctor`, then look at `./splincectl logs splince`.

| Symptom | Cause |
| --- | --- |
| Error 502 from Cloudflare | The route does not point to `http://splince:8080`, or the server is not running. |
| Error 530 or 1033 | The tunnel is not connected. Check `./splincectl logs tunnel` and the token. |
| The app opens but stays offline | WebSockets are turned off in the proxy, or an access policy blocks `/api/`. |
| "Invalid configuration" in the logs | The lines below it name the settings to correct in `.env`. |
| Requests are refused as `forbidden` | The address in the browser is not the one in `PUBLIC_URL`. |
| Sign-in fails although everything is reachable | The clock of the server or the device is wrong. |
| Calls ring but stay silent | The participants need a relay, see [Calls](#calls). |
| No notifications on iPhone | The app was opened in Safari instead of from the Home Screen. |
| `.env` changes have no effect | Run `./splincectl start`; restarting the container is not enough. |

To remove Splince **including all data**, run `docker compose --profile '*' down --volumes`.

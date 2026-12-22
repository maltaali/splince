#!/usr/bin/env bash
# Runs Splince with PM2 on a machine that already uses it. With Docker, use ./splincectl instead.
set -euo pipefail
# In some languages, Turkish for one, ranges such as [A-Z] do not cover all Latin letters.
export LC_ALL=C
umask 077
cd -- "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/.."

NODE=${SPLINCE_NODE:-node}

usage() {
  cat <<'EOF'
Usage: deploy/pm2.sh <command>

  setup            Ask a few questions, write .env, build and start
  update           Back up, fetch the latest version, build and restart
  backup [dir]     Write one archive with all data and settings (default: backups/)
  restore <file>   Replace all data with the contents of a backup
  close <id>       Close the account with this Splince ID for good
EOF
}

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

setting() { [[ ! -f .env ]] || sed -n "s/^$1=//p" .env | tail -n 1; }

check_tools() {
  [[ $EUID -ne 0 ]] || die "Run this as the user whose PM2 runs your apps, without sudo."
  if [[ ! -w . || (-e .env && ! (-r .env && -w .env)) ]]; then
    die "Some files here belong to another user, probably because of sudo. Run: sudo chown -R \"\$(id -un):\$(id -gn)\" \"$PWD\""
  fi
  command -v pm2 >/dev/null || die "PM2 is not installed. Run: npm install -g pm2"
  command -v "$NODE" >/dev/null || die "Node.js is not installed."
  # PM2 may find another version after a reboot, so it gets the full path.
  NODE=$(command -v "$NODE")
  export SPLINCE_NODE=$NODE
  local major
  major=$("$NODE" -p 'process.versions.node.split(".")[0]')
  ((major >= 24)) || die "Splince needs Node.js 24 or newer, this is $major. If other apps need the old version, install a second one and set SPLINCE_NODE to its path."
}

build() {
  npm ci --workspace server --workspace web --include-workspace-root --no-audit --no-fund
  npm run build
}

start() {
  pm2 startOrRestart ecosystem.config.cjs --update-env
  pm2 save
  local url
  url=http://127.0.0.1:$(setting PORT)/api/health
  for _ in {1..20}; do
    curl -fs "$url" >/dev/null 2>&1 && return
    sleep 1
  done
  die "The server does not answer at $url. Run pm2 logs splince to see why."
}

cmd_setup() {
  check_tools
  # splincectl leaves a file without an address when its setup is cancelled.
  if [[ -z $(setting PUBLIC_URL) ]]; then
    local domain port
    read -r -p "Domain, e.g. splince.example.com: " domain
    domain=${domain#http*://}
    domain=${domain%%/*}
    [[ $domain =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || die "That does not look like a domain."
    read -r -p "Free port on this machine [8080]: " port
    port=${port:-8080}
    [[ $port =~ ^[0-9]{2,5}$ ]] || die "That is not a port."
    (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null && die "Port $port is already in use. Choose another one."
    cat >.env <<EOF
PUBLIC_URL=https://$domain
PORT=$port
REGISTRATION=invite
INVITE_CODE=$(od -An -N10 -tx1 /dev/urandom | tr -d ' \n')
# cloudflare for Cloudflare Tunnel, forwarded for another reverse proxy
TRUST_PROXY=cloudflare
# More settings are described in .env.example.
EOF
  fi
  [[ -n $(setting PORT) ]] || die "PORT is missing in .env."
  build
  start
  echo
  echo "Splince is running. Route $(setting PUBLIC_URL) to http://localhost:$(setting PORT)."
  [[ $(setting REGISTRATION) != invite ]] || echo "Invite code: $(setting INVITE_CODE)"
}

cmd_update() {
  check_tools
  [[ -f .env ]] || die "There is no .env yet. Run deploy/pm2.sh setup first."
  cmd_backup
  git pull --ff-only
  build
  start
  echo "Splince is up to date."
}

# The archive has the same layout as one from splincectl, so either can read the other's.
cmd_backup() {
  [[ -f .env && -f data/splince.db ]] || die "There is nothing to back up here."
  local dir=${1:-backups} work file
  mkdir -p -- "$dir"
  file=$dir/splince-$(date +%Y%m%d-%H%M%S).tar.gz
  work=data/.backup
  rm -rf -- "$work"
  mkdir -p "$work/blobs"
  DATA_DIR=data "$NODE" --env-file=.env server/src/main.ts backup "$work/splince.db"
  [[ ! -d data/blobs ]] || cp -al data/blobs/. "$work/blobs/"
  [[ ! -f data/vapid.json ]] || cp data/vapid.json "$work/"
  cp .env "$work/env"
  tar -czf "$file.partial" -C "$work" .
  rm -rf -- "$work"
  mv -- "$file.partial" "$file"
  echo "Saved $file. It contains the server's secrets; keep a copy on another machine."
}

cmd_restore() {
  check_tools
  local file=${1:-} answer
  [[ -f $file ]] || die "Usage: deploy/pm2.sh restore <file>"
  tar -tzf "$file" ./splince.db ./env >/dev/null 2>&1 || die "This is not a complete Splince backup: $file"
  read -r -p "This replaces all data on this server. Continue? [y/N] " answer
  [[ $answer == [yY] ]] || die "Cancelled. Nothing was changed."
  rm -rf data.new
  mkdir data.new
  tar -xzf "$file" -C data.new
  if [[ -f .env ]]; then rm data.new/env; else mv data.new/env .env; fi
  [[ -n $(setting PORT) ]] || echo PORT=8080 >>.env
  [[ -d web/dist ]] || build
  pm2 stop splince >/dev/null 2>&1 || true
  if [[ -d data ]]; then
    local old
    old=data.old-$(date +%Y%m%d-%H%M%S)
    mv data "$old"
    echo "The previous data is in $old. Delete it when everything works."
  fi
  mv data.new data
  start
  echo "Restored."
}

cmd_close() {
  check_tools
  local id=${1:-} answer
  [[ -n $id && -f data/splince.db ]] || die "Usage: deploy/pm2.sh close <Splince ID, in quotes if it has spaces>"
  read -r -p "This deletes the account and cannot be undone. Continue? [y/N] " answer
  [[ $answer == [yY] ]] || die "Cancelled. Nothing was changed."
  "$NODE" --env-file=.env server/src/main.ts close-account "$id"
}

case ${1:-} in
  setup) cmd_setup ;;
  update) cmd_update ;;
  backup) cmd_backup "${2:-}" ;;
  restore) cmd_restore "${2:-}" ;;
  close) cmd_close "${2:-}" ;;
  *) usage ;;
esac

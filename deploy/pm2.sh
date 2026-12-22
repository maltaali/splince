#!/usr/bin/env bash
# Runs Splince with PM2 on a machine that already uses it. With Docker, use ./splincectl instead.
set -euo pipefail
# In some languages, Turkish for one, ranges such as [A-Z] do not cover all Latin letters.
export LC_ALL=C
umask 077
cd -- "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/.."

NODE=${SPLINCE_NODE:-node}
RCLONE=${SPLINCE_RCLONE:-rclone}
KEY_FILE=.backup-key
# Outside data/, which a restore replaces.
OFFSITE_LOG=offsite.log
CRON_MARK='# splince-offsite'

usage() {
  cat <<'EOF'
Usage: deploy/pm2.sh <command>

  setup            Ask a few questions, write .env, build and start
  update           Back up, fetch the latest version, build and restart
  backup [dir]     Write one archive with all data and settings (default: backups/)
  restore <file>   Replace all data with the contents of a backup, encrypted (.gpg) or not
  offsite <target> Save an encrypted backup every night to a folder on another disk or to an rclone remote:path
  offsite run      Save one now
  offsite status   Show the target, the last success and the last error
  offsite off      Stop the nightly backup, keep the key and all backups
  close <id>       Close the account with this Splince ID for good
EOF
}

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

setting() { [[ ! -f .env ]] || sed -n "s/^$1=//p" .env | tail -n 1; }

check_user() {
  [[ $EUID -ne 0 ]] || die "Run this as the user whose PM2 runs your apps, without sudo."
  if [[ ! -w . || (-e .env && ! (-r .env && -w .env)) ]]; then
    die "Some files here belong to another user, probably because of sudo. Run: sudo chown -R \"\$(id -un):\$(id -gn)\" \"$PWD\""
  fi
}

check_tools() {
  check_user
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

# Fills a work folder with what goes into an archive. The layout is the same as in splincectl,
# so either can read the other's archives.
snapshot() {
  local work=$1 files=$2
  rm -rf -- "$work"
  mkdir -p "$work/blobs"
  DATA_DIR=data "$NODE" --env-file=.env server/src/main.ts backup "$work/splince.db"
  [[ $files != yes || ! -d data/blobs ]] || cp -al data/blobs/. "$work/blobs/"
  [[ ! -f data/vapid.json ]] || cp data/vapid.json "$work/"
  cp .env "$work/env"
}

cmd_backup() {
  [[ -f .env && -f data/splince.db ]] || die "There is nothing to back up here."
  local dir=${1:-backups} work file
  mkdir -p -- "$dir"
  file=$dir/splince-$(date +%Y%m%d-%H%M%S).tar.gz
  work=data/.backup
  snapshot "$work" yes
  tar -czf "$file.partial" -C "$work" .
  rm -rf -- "$work"
  mv -- "$file.partial" "$file"
  echo "Saved $file. It contains the server's secrets; keep a copy on another machine."
}

# gpg with an empty home of its own, so it depends neither on this user's settings nor on a running agent.
start_gpg() {
  command -v gpg >/dev/null || die "gpg is not installed. It is in the package gnupg."
  GPG_HOME=$(mktemp -d)
}

stop_gpg() {
  [[ -n ${GPG_HOME:-} ]] || return 0
  gpgconf --homedir "$GPG_HOME" --kill gpg-agent >/dev/null 2>&1 || true
  rm -rf -- "$GPG_HOME"
}

crypt() { gpg --homedir "$GPG_HOME" --quiet --batch --pinentry-mode loopback --passphrase-file "$KEY_FILE" "$@"; }

unpack() { if [[ $1 == *.gpg ]]; then crypt --decrypt <"$1"; else cat <"$1"; fi; }

# The right key shows the first bytes of a gzip file, even if the rest is damaged.
key_opens() {
  [[ -s $KEY_FILE ]] || return 1
  local start
  start=$(unpack "$1" 2>/dev/null | head -c 2 | od -An -tx1 || true)
  [[ $start == ' 1f 8b' ]]
}

find_key() {
  trap stop_gpg EXIT
  start_gpg
  ! key_opens "$1" || return 0
  local key plain
  read -r -p "Key of this backup: " key
  # Keys made here are 32 letters and digits; case, spaces and hyphens do not matter.
  plain=$(printf '%s' "$key" | tr '[:upper:]' '[:lower:]' | tr -d ' -')
  [[ ! $plain =~ ^[a-z2-7]{32}$ ]] || key=$(group_key "$plain")
  KEY_FILE=$GPG_HOME/key
  printf '%s\n' "$key" >"$KEY_FILE"
  key_opens "$1" || die "The key is wrong or the file is damaged. Nothing was changed."
}

group_key() { sed 's/..../&-/g; s/-$//' <<<"$1"; }

cmd_restore() {
  check_tools
  local file=${1:-} answer
  [[ -f $file ]] || die "Usage: deploy/pm2.sh restore <file>"
  [[ $file != *.gpg ]] || find_key "$file"
  unpack "$file" 2>/dev/null | tar -tzf - ./splince.db ./env >/dev/null 2>&1 || die "This is not a complete Splince backup: $file"
  read -r -p "This replaces all data on this server. Continue? [y/N] " answer
  [[ $answer == [yY] ]] || die "Cancelled. Nothing was changed."
  rm -rf data.new
  mkdir data.new
  unpack "$file" | tar -xzf - -C data.new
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

# Reads, writes, moves, deletes or lists files at a target, which is a folder or an rclone remote.
at_target() {
  local to=$1 action=$2 name=${3:-} new=${4:-} base
  case $to in
    */ | *:) base=$to ;;
    *) base=$to/ ;;
  esac
  if [[ $to == /* ]]; then
    case $action in
      # Without sync, a disk that is unplugged soon after may miss the end of the file.
      write) cat >"$base$name" && sync -- "$base$name" ;;
      read) cat -- "$base$name" ;;
      move) mv -- "$base$name" "$base$new" ;;
      delete) rm -f -- "$base$name" ;;
      list) find "$base" -maxdepth 1 -type f -printf '%f\n' ;;
    esac
  else
    # Nobody can answer a question at night.
    local rclone=("$RCLONE" --ask-password=false)
    case $action in
      write) "${rclone[@]}" rcat "$base$name" ;;
      read) "${rclone[@]}" cat "$base$name" ;;
      move) "${rclone[@]}" moveto "$base$name" "$base$new" ;;
      delete) "${rclone[@]}" deletefile "$base$name" ;;
      list) "${rclone[@]}" lsf --files-only "$to" ;;
    esac
  fi
}

check_target() {
  local to=$1 remotes
  if [[ $to == /* ]]; then
    [[ -d $to ]] || die "The folder $to does not exist. If it is on another disk, check that the disk is mounted."
  else
    [[ $to == [!:-]*:* ]] || die "The target must be a folder starting with / or an rclone target such as remote:path."
    command -v "$RCLONE" >/dev/null || die "rclone is not installed. See https://rclone.org/install/"
    remotes=$("$RCLONE" --ask-password=false listremotes) || die "rclone cannot read its settings."
    grep -Fxq -- "${to%%:*}:" <<<"$remotes" || die "rclone has no remote named ${to%%:*}. Create it with: rclone config"
  fi
}

mount_of() { [[ $1 != /* ]] || stat -c %m -- "$1/."; }

# Written by save_setting, or by hand with or without quotes.
saved() {
  local value
  value=$(setting "$1")
  value=${value#\'}
  printf '%s' "${value%\'}"
}

save_setting() {
  local file
  file=$(readlink -f .env)
  {
    grep -av "^$1=" "$file" || [[ $? -eq 1 ]]
    [[ -z $2 ]] || printf "%s='%s'\n" "$1" "$2"
  } >"$file.new"
  mv -- "$file.new" "$file"
}

log_offsite() {
  {
    tail -n 99 "$OFFSITE_LOG" 2>/dev/null || true
    printf '%s %s\n' "$(date '+%F %T')" "$*"
  } >offsite.new.log && mv offsite.new.log "$OFFSITE_LOG"
}

clean_offsite() {
  [[ -z ${PARTIAL:-} ]] || at_target "$CLEAN_TO" delete "$PARTIAL" >/dev/null 2>&1 || true
  rm -rf -- data/.offsite
  stop_gpg
}

# Runs in a subshell, see offsite_run.
offsite_backup() {
  local to=$1 mount=$2 name=$3 keep names old
  local pattern='splince-[0-9]{8}-[0-9]{6}\.tar\.gz\.gpg'
  check_user
  [[ -n $to ]] || die "There is no target yet. Run: deploy/pm2.sh offsite <target>"
  [[ -f .env && -f data/splince.db ]] || die "There is nothing to back up here."
  [[ -s $KEY_FILE ]] || die "The file $KEY_FILE is missing. Put your key back, or run deploy/pm2.sh offsite <target> for a new one."
  command -v "$NODE" >/dev/null || die "Node.js was not found at $NODE. Run deploy/pm2.sh offsite <target> again."
  keep=$(saved BACKUP_KEEP)
  keep=${keep:-14}
  [[ $keep =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP must be a positive number."
  check_target "$to"
  # The empty folder of an unmounted disk still exists, but on the system disk.
  [[ $(mount_of "$to") == "$mount" ]] || die "The disk for $to is not mounted where it was during setup. If that is intended, run deploy/pm2.sh offsite <target> again."
  exec 9<data
  flock -n 9 || die "Another offsite backup is still running."

  CLEAN_TO=$to
  trap clean_offsite EXIT
  trap 'exit 143' HUP INT TERM
  start_gpg
  snapshot data/.offsite "$(saved BACKUP_FILES)"
  PARTIAL=$name.partial
  tar -czf - -C data/.offsite . | crypt --symmetric --cipher-algo AES256 --compress-algo none |
    at_target "$to" write "$PARTIAL" || die "Writing to $to failed."
  at_target "$to" read "$PARTIAL" | crypt --decrypt | tar -tzf - ./splince.db ./env >/dev/null ||
    die "The file at $to could not be read back."
  at_target "$to" move "$PARTIAL" "$name" || die "Renaming the file at $to failed."
  PARTIAL=

  # Timestamped names sort by age. Partial files are left when the power fails.
  names=$(at_target "$to" list) || die "The backup was saved, but the old ones at $to could not be listed."
  while IFS= read -r old; do
    [[ -z $old ]] || at_target "$to" delete "$old" || die "The backup was saved, but $old could not be deleted."
  done < <(
    sed -nE "/^$pattern\$/p" <<<"$names" | sort -r | tail -n "+$((keep + 1))"
    sed -nE "/^$pattern\.partial\$/p" <<<"$names"
  )
}

offsite_run() {
  local to=$1 mount=$2 name output status
  name=splince-$(date +%Y%m%d-%H%M%S).tar.gz.gpg
  # When stopped, the subshell cleans up and ends, and this shell still writes the log.
  trap : HUP INT TERM
  # In a condition, set -e would not stop at errors inside.
  set +e
  output=$(
    set -e
    offsite_backup "$to" "$mount" "$name" 2>&1
  )
  status=$?
  set -e
  trap - HUP INT TERM
  if ((status != 0)); then
    # One line for the log, without stack traces and the complaints of the other half of a pipe.
    output=$(sed '/^ *at /d; /Broken pipe$/d' <<<"${output:-Stopped with code $status.}" | tr -s '[:space:][:cntrl:]' ' ')
    output=${output% }
    ((${#output} <= 500)) || output=...${output: -500}
    log_offsite "failed ${output#Error: }" || true
    die "The offsite backup failed. ${output#Error: }"
  fi
  log_offsite "ok $name"
  echo "Saved $name to $to."
}

# Quoted for the shell. Cron itself turns % into a line break unless it is escaped.
cron_quote() {
  local text
  text=$(sed "s/'/'\\\\''/g; s/%/\\\\%/g" <<<"$1")
  printf "'%s'" "$text"
}

read_crontab() {
  local problem
  if ! problem=$(crontab -l 2>&1 >"$1"); then
    [[ $problem == *"no crontab for"* ]] || die "Your crontab could not be read, so it was not changed: $problem"
    : >"$1"
  fi
}

# Replaces the line of this script in the user's crontab, or removes it if there is no new one.
# Called in a condition, where set -e does nothing, so every step checks for errors itself.
write_cron() (
  dir=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$dir"' EXIT
  read_crontab "$dir/old"
  {
    { grep -av "$CRON_MARK\$" "$dir/old" || [[ $? -eq 1 ]]; } &&
      { [[ -z $1 ]] || printf '%s\n' "$1"; }
  } >"$dir/new" || exit 1
  cmp -s "$dir/old" "$dir/new" || crontab - <"$dir/new"
)

offsite_setup() {
  local to=$1 mount tool line key
  check_tools
  [[ -f .env && -f data/splince.db ]] || die "There is nothing to back up yet. Run deploy/pm2.sh setup first."
  for tool in gpg flock crontab base32; do
    command -v "$tool" >/dev/null || die "$tool is not installed."
  done
  [[ $to != *[[:cntrl:]\']* && $PWD$NODE != *[[:cntrl:]]* ]] || die "The path contains characters that do not work here."
  while [[ $to == /*/ ]]; do to=${to%/}; done
  check_target "$to"
  mount=$(mount_of "$to")
  [[ $mount != *\'* ]] || die "The path contains characters that do not work here."
  if [[ $to == /* && $(stat -c %d -- "$to/.") == "$(stat -c %d .)" ]]; then
    echo "Warning: $to is on the same disk as Splince. If this disk fails, the backups are lost too." >&2
  fi
  # Finds out now, not after the backup, if the crontab cannot be used.
  read_crontab /dev/null

  if [[ ! -s $KEY_FILE ]]; then
    key=$(group_key "$(head -c 20 /dev/urandom | base32 | tr '[:upper:]' '[:lower:]')")
    printf '%s\n' "$key" >"$KEY_FILE"
    echo "A new key was created. Write it down and keep it away from this server: without it, nobody can open the backups."
    # Not into a log or a pipe.
    [[ ! -t 1 ]] || printf '\n  %s\n\n' "$key"
    echo "To see it again: cat $(printf %q "$PWD/$KEY_FILE")"
  fi
  chmod 600 "$KEY_FILE"

  echo "Saving the first backup. This can take a while."
  offsite_run "$to" "$mount"
  # Only now, so a mistake does not break a nightly backup that already works.
  save_setting BACKUP_TO "$to"
  save_setting BACKUP_MOUNT "$mount"

  line="30 3 * * * SPLINCE_NODE=$(cron_quote "$NODE")"
  [[ $to == /* ]] || line+=" SPLINCE_RCLONE=$(cron_quote "$(command -v "$RCLONE")")"
  line+=" $(cron_quote "$PWD/deploy/pm2.sh") offsite run >/dev/null $CRON_MARK"
  write_cron "$line" || die "The backup was saved, but the nightly run could not be added to your crontab."
  echo "From now on this happens every night at 03:30. Check it with: deploy/pm2.sh offsite status"
}

offsite_status() {
  local to last error nightly
  to=$(saved BACKUP_TO)
  if [[ -f $OFFSITE_LOG ]]; then
    last=$(sed -nE 's/^(.{19}) ok /\1  /p' "$OFFSITE_LOG" | tail -n 1)
    error=$(sed -nE 's/^(.{19}) failed /\1  /p' "$OFFSITE_LOG" | tail -n 1)
  fi
  if ! nightly=$(crontab -l 2>/dev/null); then
    nightly="off (no crontab, or it cannot be read)"
  elif grep -aq "^[^#].*$CRON_MARK\$" <<<"$nightly"; then
    nightly="on, at 03:30"
  else
    nightly=off
  fi
  echo "Target:        ${to:-none}"
  echo "Nightly:       $nightly"
  echo "Last success:  ${last:-none}"
  echo "Last error:    ${error:-none}"
}

cmd_offsite() {
  case ${1:-} in
    '') die "Usage: deploy/pm2.sh offsite <folder or remote:path> | run | status | off" ;;
    run) offsite_run "$(saved BACKUP_TO)" "$(saved BACKUP_MOUNT)" ;;
    status) offsite_status ;;
    off)
      write_cron "" || exit 1
      echo "The nightly backup is off. The key and all backups are still there."
      ;;
    *) offsite_setup "$1" ;;
  esac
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
  offsite) cmd_offsite "${2:-}" ;;
  close) cmd_close "${2:-}" ;;
  *) usage ;;
esac

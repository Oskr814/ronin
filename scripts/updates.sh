#!/usr/bin/env bash
# Updating ronin with one click from the dashboard (#1357): off until someone
# turns it on here, on the installation's machine.
#   scripts/updates.sh enable     adds a service of this machine's (systemd or
#                                 launchd) that updates when it's asked to.
#                                 Needs gh, to check each version's signature
#   scripts/updates.sh disable    takes it out
#   scripts/updates.sh status     whether it's on
#   scripts/updates.sh run        what the service runs: the update asked for
# With more than one installation in this folder, which:
#   … --server | --personal | --runner
# On a runner's machine (scripts/runner.sh), it goes by itself to its central
# node's version, never to another.
#
# No container is given this machine's Docker. The dashboard leaves in
# updates/inbox (updates-personal/inbox) which version, and the service, which isn't running until
# then, reads only that: it goes to a version this repository has published,
# newer than the one that runs. It runs as whoever enables it, without sudo.
# The change is the usual scripts' (deploy.sh, local.sh). If the new version
# doesn't start, it goes back to the one there was, with its database.
# How it goes is in status.json, there too, which the dashboard shows, and
# whole in updates.log.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

usage() { echo "Uso: scripts/updates.sh enable | disable | status [--server | --personal | --runner]" >&2; exit 2; }

action="${1:-}"
# shellcheck source=scripts/image.sh
. scripts/image.sh
# shellcheck source=scripts/env-check.sh
. scripts/env-check.sh
choose_installation "${2:-}" || { [ $? -ne 3 ] || usage; exit 2; }

HERE="$PWD"
BOX="$HERE/$(updates_folder)"
LOG="$BOX.log"
NAME="ronin-updates-$(printf '%s' "$HERE:$MODE" | cksum | cut -d' ' -f1)"
# The copy of the database to go back to: next to it, in Postgres's own
# volume, and only while the update lasts.
COPY=/var/lib/postgresql/data/ronin-before-update.dump
# How the service says, when it's turned on, that it can't use gh.
NO_GH=3

# --- The service ---

# Which one this machine has; root's is the system's, anyone else's, their own.
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
if [ "$(id -u)" = 0 ]; then
  UNITS=/etc/systemd/system
  ctl() { systemctl "$@"; }
else
  UNITS="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
  ctl() { systemctl --user "$@"; }
fi
AGENT="$HOME/Library/LaunchAgents/$NAME.plist"

manager() {
  if [ "$(uname)" = Darwin ]; then
    echo launchd
  elif command -v systemctl >/dev/null 2>&1 && ctl show-environment >/dev/null 2>&1; then
    echo systemd
  fi
}

write_systemd() {
  mkdir -p "$UNITS"
  cat > "$UNITS/$NAME.service" <<EOF
[Unit]
Description=Actualiza la instalación de ronin de $HERE

[Service]
Type=oneshot
WorkingDirectory=$HERE
Environment="PATH=$PATH"
${DOCKER_HOST:+Environment="DOCKER_HOST=$DOCKER_HOST"}
ExecStart=/usr/bin/env bash "$HERE/scripts/updates.sh" run --$MODE
EOF
  cat > "$UNITS/$NAME.path" <<EOF
[Unit]
Description=Espera un pedido de actualización de ronin en $HERE

[Path]
PathExists=$BOX/inbox/request

[Install]
WantedBy=$([ "$(id -u)" = 0 ] && echo multi-user.target || echo default.target)
EOF
  ctl daemon-reload
  # Without a request, it only checks that it can use Docker and gh.
  if ! ctl start "$NAME.service"; then
    local code
    code="$(ctl show "$NAME.service" -p ExecMainStatus --value 2>/dev/null || true)"
    remove_systemd
    if [ "$code" = "$NO_GH" ]; then
      echo "ronin: el servicio no puede usar la sesión de gh: puede estar solo en esta terminal (GH_TOKEN). Hace falta iniciarla con: gh auth login" >&2
    else
      echo "ronin: el servicio no puede usar Docker. Si te acaban de dar permiso para usarlo, hace falta reiniciar la máquina." >&2
    fi
    return 1
  fi
  ctl enable --now "$NAME.path" 2>/dev/null
  # Theirs stops when they log out, unless the machine is told to keep it.
  if [ "$(id -u)" != 0 ] && [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]; then
    loginctl enable-linger 2>/dev/null \
      || echo "ronin: el servicio para al cerrar tu sesión en esta máquina. Para que siga: sudo loginctl enable-linger $(id -un)"
  fi
}

remove_systemd() {
  ctl disable --now "$NAME.path" 2>/dev/null || true
  rm -f "$UNITS/$NAME.path" "$UNITS/$NAME.service"
  ctl daemon-reload
}

write_launchd() {
  mkdir -p "$(dirname "$AGENT")"
  cat > "$AGENT" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$NAME</string>
  <key>ProgramArguments</key><array>
    <string>/bin/bash</string><string>$HERE/scripts/updates.sh</string><string>run</string><string>--$MODE</string>
  </array>
  <key>WorkingDirectory</key><string>$HERE</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$PATH</string>
    ${DOCKER_HOST:+<key>DOCKER_HOST</key><string>$DOCKER_HOST</string>}
  </dict>
  <key>QueueDirectories</key><array><string>$BOX/inbox</string></array>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)/$NAME" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$AGENT" || { rm -f "$AGENT"; return 1; }
}

remove_launchd() {
  launchctl bootout "gui/$(id -u)/$NAME" 2>/dev/null || true
  rm -f "$AGENT"
}

# Whoever updates with one click doesn't see what a script says: the
# signature of what's downloaded has to be checkable from the start.
needs_gh() {
  if ! command -v gh >/dev/null 2>&1; then
    echo "ronin: hace falta gh en esta máquina, para comprobar la firma de cada versión. Se instala desde https://cli.github.com, y después: gh auth login" >&2
  elif ! gh attestation --help >/dev/null 2>&1; then
    echo "ronin: el gh de esta máquina es de una versión vieja, que no comprueba firmas. La reciente está en https://cli.github.com" >&2
  elif ! gh auth status --hostname github.com >/dev/null 2>&1; then
    echo "ronin: gh no tiene la sesión iniciada, y hace falta para comprobar la firma de cada versión. Se inicia con: gh auth login" >&2
  else
    return 0
  fi
  return 1
}

enable() {
  local which
  [ -f "$ENV_FILE" ] || { echo "ronin: aquí no hay una instalación: falta $ENV_FILE." >&2; exit 1; }
  if [ -z "$(image_version)" ]; then
    echo "ronin: esta instalación construye su imagen, y con un clic solo se pasa a versiones publicadas. Primero: $(by_hand)" >&2
    exit 1
  fi
  which="$(manager)"
  [ -n "$which" ] || { echo "ronin: esta máquina no tiene systemd ni launchd. Para actualizar: $(by_hand)" >&2; exit 1; }
  needs_gh || exit 1
  # They go inside the service's file, where these mean something else.
  case "$HERE$PATH${DOCKER_HOST:-}" in
    *[\"\\\&\<\>%$]* | *$'\n'*) echo "ronin: la ruta de la instalación o PATH tienen caracteres que el servicio no admite (\" \\ & < > % \$)." >&2; exit 1 ;;
  esac

  mkdir -p "$BOX/inbox" 2>/dev/null || true
  # Docker makes it root's when the installation started before it was there.
  if [ ! -w "$BOX" ] || [ ! -w "$BOX/inbox" ]; then
    docker run --rm --network none -v "$BOX:/box" --entrypoint sh "$RONIN_REGISTRY:$(image_version)" \
      -c "mkdir -p /box/inbox && chown -R $(id -u):$(id -g) /box" || { echo "ronin: no se pudo preparar $BOX." >&2; exit 1; }
  fi
  rm -f "$BOX"/inbox/*
  "write_$which"
  date -u +%Y-%m-%dT%H:%M:%SZ > "$BOX/enabled"
  if [ "$MODE" = runner ]; then
    echo "ronin: listo. Este runner pasa solo a la versión de su nodo central, cuando no tiene corridas."
  else
    echo "ronin: listo. Ya se puede actualizar con un clic, en Ajustes → Instalación."
  fi
}

disable() {
  local which
  which="$(manager)"
  rm -f "$BOX/enabled" "$BOX"/inbox/*
  [ -z "$which" ] || "remove_$which"
  echo "ronin: listo. Para actualizar: $(by_hand)"
}

status() {
  if [ -f "$BOX/enabled" ]; then
    echo "ronin: esta instalación se actualiza cuando se lo piden $([ "$MODE" = runner ] && echo 'desde su nodo central' || echo 'desde el tablero'). Para quitarlo: scripts/updates.sh disable"
  else
    echo "ronin: no está habilitado. Para habilitarlo: scripts/updates.sh enable"
  fi
}

by_hand() {
  case "$MODE" in
    personal) echo "scripts/local.sh update" ;;
    runner) echo "scripts/runner.sh update <versión del nodo central>" ;;
    *) echo "scripts/deploy.sh --version latest" ;;
  esac
}

# --- The update ---

STATE="" STEP="" REASON="" BACK=false ORIGIN="" BYTES=0 TOTAL=0 FROM="" BY="" STARTED=""

# Whole or not at all: the dashboard reads it while it's written. Everything
# in it is a word of this script's, a number, a version or a GitHub account.
tell() {
  local tmp
  tmp="$(mktemp "$BOX/.status.XXXXXX")"
  printf '{"state":"%s","step":"%s","reason":"%s","back":%s,"origin":"%s","bytes":%s,"total":%s,"version":"%s","from":"%s","by":"%s","startedAt":"%s","at":"%s"}\n' \
    "$STATE" "$STEP" "$REASON" "$BACK" "$ORIGIN" "$BYTES" "$TOTAL" "$WANTED" "$FROM" "$BY" "$STARTED" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$tmp"
  chmod 644 "$tmp"
  mv -f "$tmp" "$BOX/status.json"
}

step() { STEP="$1"; tell; echo "actualizar: $1"; }

# Said in the dashboard by its reason; the detail is in the log.
fail() {
  STATE=failed
  REASON="$1"
  tell
  echo "actualizar: no se pudo ($1)" >&2
  exit 1
}

finish() {
  [ -z "${BEAT:-}" ] || kill "$BEAT" 2>/dev/null || true
  [ -z "${WORK:-}" ] || rm -rf "$WORK"
  if [ "$STATE" = going ]; then
    STATE=failed REASON=interrupted
    tell
  fi
}

# As text, versions compare by their numbers: v2026.12.24-9 before -10.
in_order() { local v="${1#v}"; printf '%s%06d' "${v%-*}" "$((10#${v##*-}))"; }

# A copy of the repository brings its compose files and scripts with git:
# only forward, and never over changes of one's own.
code_ready() {
  [ -f Dockerfile ] || return 0
  [ "$(git symbolic-ref --short HEAD 2>/dev/null)" = main ] && git diff --quiet HEAD && GIT_TERMINAL_PROMPT=0 git fetch -q origin main \
    && git merge-base --is-ancestor HEAD FETCH_HEAD
}

# Docker itself says how many bytes came; `docker pull` doesn't, without a
# terminal. ronin's image counts them (src/apps/cli/pull-progress.ts), without
# the layers of the version there is, which aren't downloaded again. If any of
# it can't be, the version is still downloaded, without the amount.
pull_counting() {
  local socket ref="$RONIN_REGISTRY:$WANTED"
  socket="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}"
  case "$socket" in unix://*) ;; *) return 0 ;; esac
  {
    docker manifest inspect -v "$ref" | tr -d '\n' && echo
    docker manifest inspect -v "$RONIN_REGISTRY:$FROM" | tr -d '\n' || true
    echo
    curl -sN --unix-socket "${socket#unix://}" -X POST "http://docker/images/create?fromImage=$RONIN_REGISTRY&tag=$WANTED"
  } | docker run --rm -i --network none --entrypoint node "$RONIN_REGISTRY:$FROM" dist/apps/cli/pull-progress.js "$(docker version --format '{{.Server.Arch}}')" \
    | while read -r bytes total; do echo "$bytes $total" > "$WORK/bytes.new" && mv -f "$WORK/bytes.new" "$WORK/bytes"; done
}

pull() {
  docker image inspect "$RONIN_REGISTRY:$WANTED" >/dev/null 2>&1 && return 0
  pull_counting || true
  docker image inspect "$RONIN_REGISTRY:$WANTED" >/dev/null 2>&1 || docker pull -q "$RONIN_REGISTRY:$WANTED"
}

# Downloads while it says how much, and until it's cancelled.
download() {
  local job
  # A group of its own: cancelling stops all of it.
  set -m
  pull > "$WORK/pull" 2>&1 &
  job=$!
  set +m
  while kill -0 "$job" 2>/dev/null; do
    if [ -e "$BOX/inbox/cancel" ]; then
      kill -- "-$job" 2>/dev/null || true
      rm -f "$BOX/inbox/cancel"
      STATE=canceled
      tell
      echo "actualizar: cancelado"
      exit 0
    fi
    if [ -s "$WORK/bytes" ]; then
      read -r BYTES TOTAL < "$WORK/bytes" || true
      tell
    fi
    sleep 1
  done
  wait "$job" && return 0
  cat "$WORK/pull" >&2
  if grep -qi 'no space left' "$WORK/pull"; then fail space; fi
  fail download
}

# A runner has no database.
migrations() { [ "$MODE" = runner ] || compose exec -T postgres psql -U ronin -d ronin -Atc 'select name from kysely_migration order by name'; }

# ronin answers, whatever it says, and still does a while later; not if it
# keeps falling down.
answers() {
  # A runner listens to nobody: that it runs is all there is.
  if [ "$MODE" = runner ]; then
    [ "$(docker inspect -f '{{.State.Status}}' "$(compose ps -aq runner)")" = running ]
    return
  fi
  compose exec -T ronin node -e \
    "fetch('http://127.0.0.1:' + (process.env.SERVER_TAILNET_PORT || 3940)).then((r) => process.exit(r.status < 500 ? 0 : 1), () => process.exit(1))" \
    >/dev/null 2>&1
}
falls() { docker inspect -f '{{.RestartCount}}' "$(compose ps -aq "$SERVICE")"; }

starts() {
  local before now deadline=$((SECONDS + ${RONIN_START_TIMEOUT:-300}))
  while [ "$SECONDS" -lt "$deadline" ]; do
    before="$(falls)" && [ "$before" -lt 3 ] || return 1
    if answers; then
      sleep 10
      now="$(falls)" || return 1
      [ "$now" = "$before" ] && answers && return 0
    fi
    sleep 2
  done
  return 1
}

forget_copy() { [ "$MODE" = runner ] || compose exec -T postgres rm -f "$COPY" || true; }

# The scripts there are now, which may already be the new version's.
start_it() {
  if [ "$MODE" = personal ]; then
    RONIN_UPDATING=1 RONIN_OWNER_LOGIN="$(env_value RONIN_OWNER_LOGIN)" bash scripts/local.sh up
  elif [ "$MODE" = runner ]; then
    bash scripts/runner.sh update "$(env_value RONIN_VERSION)"
  else
    bash scripts/deploy.sh api
  fi
}

# Back to the version there was. The database only if the new one changed it:
# otherwise it's the same, with what happened meanwhile.
go_back() {
  local now
  echo "actualizar: $WANTED no arrancó, vuelve a $FROM" >&2
  compose logs --no-log-prefix --tail 40 "$SERVICE" >&2 || true
  compose stop "$SERVICE" || true
  now="$(migrations)" || return 1
  if [ "$now" != "$APPLIED" ]; then
    compose exec -T -e PGOPTIONS='-c client_min_messages=warning' postgres sh -c "
      set -o pipefail
      {
        echo 'begin; drop schema public cascade; create schema public authorization pg_database_owner; grant usage on schema public to public;'
        pg_restore --no-owner -f - $COPY && echo 'commit;'
      } | psql -q -o /dev/null -v ON_ERROR_STOP=1 -U ronin -d ronin" || return 1
  fi
  env_write RONIN_VERSION "$FROM"
  export RONIN_SKIP_ENV_CHECK=1
  start_it && starts
}

update() {
  FROM="$(docker inspect -f '{{.Config.Image}}' "$(compose ps -q "$SERVICE")" 2>/dev/null || true)"
  FROM="${FROM#"$RONIN_REGISTRY:"}"
  version_ok "$FROM" || FROM="$(image_version)"
  step download
  version_ok "$FROM" || fail built
  [[ "$(in_order "$WANTED")" > "$(in_order "$FROM")" ]] || fail older

  local code=0
  curl -fsSL --max-time 20 -o /dev/null "$RONIN_RELEASES/tag/$WANTED" || code=$?
  case "$code" in 0) ;; 22) fail unpublished ;; *) fail download ;; esac
  code_ready || fail code
  download

  step origin
  if can_check_origin; then
    check_origin "$WANTED" || fail origin
    ORIGIN=checked
  else
    ORIGIN=unchecked
  fi

  # The new version's scripts look again, with what it needs.
  [ "$MODE" != server ] || env_ready || fail env

  [ "$MODE" = runner ] || step backup
  if [ "$MODE" = server ] && [ -n "$(env_value BACKUP_AGE_RECIPIENTS)" ]; then
    bash scripts/backup.sh || fail backup
  fi
  APPLIED="$(migrations)" || fail backup
  [ "$MODE" = runner ] || compose exec -T postgres sh -c "umask 077; pg_dump -U ronin -Fc -f $COPY ronin" || fail backup

  [ ! -f Dockerfile ] || git merge -q --ff-only FETCH_HEAD || fail code

  # On one's own machine it's one process: it goes once its runs have ended.
  if [ "$MODE" = personal ]; then
    step runs
    compose stop ronin || fail start
  fi
  step restart
  env_write RONIN_VERSION "$WANTED"
  if ! start_it || ! starts; then
    if go_back; then
      BACK=true
      forget_copy
    fi
    fail start
  fi
  forget_copy

  if [ "$MODE" = server ]; then
    step runs
    bash scripts/deploy.sh runner || fail runner
    sleep 15
    [ "$(docker inspect -f '{{.State.Status}} {{.RestartCount}}' "$(compose ps -aq runner)")" = "running 0" ] || fail runner
  fi
  STATE='done'
  tell
  echo "actualizar: listo, en $WANTED"
}

run() {
  local request="$BOX/inbox/request"
  if [ ! -e "$request" ]; then
    rm -f "$BOX"/inbox/* 2>/dev/null || true
    # Nothing asked for: whether it could be done.
    docker info >/dev/null 2>&1 || return 1
    can_check_origin || return "$NO_GH"
    return 0
  fi
  WANTED="" BY=""
  # A plain file of this folder's, with a version and an account; one from
  # before the machine was off isn't what anyone expects now.
  if [ -f "$request" ] && [ ! -L "$request" ] && [ -z "$(find "$request" -mmin +10)" ]; then
    read -r WANTED BY < "$request" || true
  fi
  rm -rf "$BOX"/inbox/*
  version_ok "$WANTED" || return 0
  [[ "$BY" =~ ^[A-Za-z0-9_-]+$ ]] || BY=""

  # The one before this isn't kept: it's for whoever looks into a failure.
  : > "$LOG"
  chmod 600 "$LOG"
  exec >> "$LOG" 2>&1
  STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "actualizar: a $WANTED, $STARTED"
  WORK="$(mktemp -d)"
  STATE=going
  trap finish EXIT
  trap 'exit 1' INT TERM
  # While it goes, the file's date says so: if the machine is turned off
  # halfway, the dashboard doesn't wait forever.
  (while sleep 15; do touch -c "$BOX/status.json"; done) &
  BEAT=$!
  update
}

case "$action" in
  enable | disable | status | run) "$action" ;;
  *) usage ;;
esac

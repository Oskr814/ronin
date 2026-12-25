#!/usr/bin/env bash
# ronin in personal mode (#503): on this machine, for you, with your Claude
# account and the GitHub token or App you choose in the dashboard (#1393).
# No server, no webhooks, no tailnet.
#
#   scripts/local.sh [up]        sets it up the first time (asks only what's
#                                missing) and starts it, or starts it again
#   scripts/local.sh update [versión]
#                                goes to that published version, or to the last
#                                one, and starts it again (#1381)
#   scripts/local.sh open        a new link to enter the dashboard
#   scripts/local.sh logs        follows its log
#   scripts/local.sh connections [status | use-github-issues | next]
#                                its integrations, choosing GitHub Issues, and
#                                the steps left for it to take work
#   scripts/local.sh claude-token
#   scripts/local.sh codex-login [cuenta]
#                                signs a Codex account in (default: default),
#                                and the first time makes it the agent of the
#                                workspace (#921); again when its login is lost
#   scripts/local.sh manifest <owner/name> [archivo | --quitar]
#                                the ronin.app.json ronin keeps for a repo that
#                                can't have its own (#925): saves the file,
#                                takes it out, or without either prints it
#   scripts/local.sh stop        stops it; what it knows stays in its volumes
#
# It downloads the published image of the version in .env.personal, the last
# one the first time. With `up --build` it builds its own from this checkout,
# and goes on so until `update`. An installation from before it downloaded
# keeps building.
# RONIN_PORT=<puerto> on the first start (3940 if not): kept in .env.personal.
# The same with RONIN_PREVIEW_PORTS=<desde>-<hasta>, the previews' ports on
# 127.0.0.1 (20000-20009 if not), if something of yours already uses those.
# Stopping it, or starting it again over one that runs, waits for the runs
# going on (up to 30 minutes): they aren't cut off.
#
# What it keeps: .env.personal in this checkout (readable only by you), and
# the volumes of the compose project ronin-personal (compose.local.yml).
# gh, if you have it, only says who you are, the dashboard's admin: its token
# isn't used. Without it, you're asked. The GitHub credential you choose is
# kept sealed in the base.
# The repos are added in the dashboard, Ajustes → Workspaces.
# The guide: https://oskr814.github.io/ronin/operar/modo-personal/
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE=.env.personal
# --env-file: compose.local.yml takes the database password from it too.
compose() { docker compose -f compose.local.yml --env-file "$ENV_FILE" "$@"; }
# shellcheck source=scripts/image.sh
. scripts/image.sh

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "ronin: falta $1. $2" >&2; exit 1; }
}

# Who you are on GitHub: gh's account, the one of the last time, or asked.
owner_login() {
  local login
  login="${RONIN_OWNER_LOGIN:-$(gh api user -q .login 2>/dev/null || true)}"
  [[ "$login" =~ ^[A-Za-z0-9_-]+$ ]] || login="$(env_value RONIN_OWNER_LOGIN)"
  if [ -z "$login" ] && [ -t 0 ]; then
    read -r -p "Tu usuario de GitHub: " login
  fi
  [[ "$login" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "ronin: falta tu usuario de GitHub: RONIN_OWNER_LOGIN=<usuario> scripts/local.sh" >&2; exit 1; }
  echo "$login"
}

# The dashboard's link, from the log of the ronin that just started.
print_link() {
  local link=""
  for _ in $(seq 1 90); do
    link="$(compose logs --no-log-prefix --since 5m ronin 2>/dev/null | grep -o 'http://[^ ]*/api/auth/local?code=[A-Za-z0-9_-]*' | tail -1 || true)"
    [ -n "$link" ] && break
    sleep 2
  done
  if [ -z "$link" ]; then
    echo "ronin: no vi el enlace todavía. Para pedir uno: scripts/local.sh open"
    return
  fi
  echo
  echo "Abre el tablero (el enlace vale 10 minutos y una sola vez):"
  echo "  $link"
}

# What's left for it to take work (#501): a workspace with its repos, and
# its issues, code and agent. Without a workspace yet, it says to create
# one (exit 3).
print_next() {
  local out="" code=0
  for _ in $(seq 1 30); do
    code=0
    out="$(compose exec -T ronin node dist/apps/cli/connections.js next 2>/dev/null)" || code=$?
    # 1: the container is still starting.
    [ "$code" = 1 ] || break
    sleep 2
  done
  echo
  if [ "$code" != 0 ] && [ "$code" != 3 ]; then
    echo "ronin: no pude ver qué le falta. Para verlo: scripts/local.sh connections"
    return
  fi
  echo "$out" | sed 's/^/- /'
}

# $1: `--build`, or the version to go to; without it, the one it has.
up() {
  local image="${1:-${RONIN_VERSION:-}}"
  need docker "Instala Docker: https://docs.docker.com/get-docker/"
  need curl "Instala curl con el gestor de paquetes de tu sistema."
  docker compose version >/dev/null 2>&1 || { echo "ronin: falta Docker Compose v2 (docker compose)." >&2; exit 1; }

  local login
  login="$(owner_login)"
  echo "ronin: el tablero es de $login."

  [ -f "$ENV_FILE" ] || { (umask 077; : > "$ENV_FILE"); echo "ronin: creé $ENV_FILE (solo lo puedes leer tú)."; }
  env_write RONIN_OWNER_LOGIN "$login"
  # Before #501 the token was kept here: now it goes sealed in the base.
  env_write RONIN_GITHUB_TOKEN ''
  # The repos were kept here before: now they're added in Ajustes → Workspaces.
  env_write RONIN_PERSONAL_REPOS ''
  # Another port, given once (RONIN_PORT=3941 scripts/local.sh): kept, as
  # compose reads it from the file every time after.
  [ -z "${RONIN_PORT:-}" ] || env_write RONIN_PORT "$RONIN_PORT"
  if [ -n "${RONIN_PREVIEW_PORTS:-}" ]; then
    [[ "$RONIN_PREVIEW_PORTS" =~ ^[0-9]+-[0-9]+$ ]] || { echo "ronin: RONIN_PREVIEW_PORTS va como desde-hasta, por ejemplo 20000-20009." >&2; exit 1; }
    env_write RONIN_PREVIEW_PORTS "$RONIN_PREVIEW_PORTS"
  fi
  if [ "$image" = --build ]; then
    use_build
  elif [ -z "$(env_value RONIN_PG_PASSWORD)" ]; then
    # The first time. RONIN_IMAGE_TAG names an image built here.
    [ -z "$image" ] && [ -n "${RONIN_IMAGE_TAG:-$(env_value RONIN_IMAGE_TAG)}" ] || use_version "${image:-$(first_version)}" new
  elif [ -n "$image" ]; then
    use_version "$image"
  fi
  [ -n "$(env_value RONIN_PG_PASSWORD)" ] || env_write RONIN_PG_PASSWORD "$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
  # What opens the integrations' credentials in the base (#501): kept here,
  # never shown. Losing it is connecting GitHub and Claude again.
  [ -n "$(env_value RONIN_CONNECTIONS_KEY)" ] || env_write RONIN_CONNECTIONS_KEY "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"

  # The image first, so the wait is only the old one stopping.
  prepare_image ronin
  # The version came with its own scripts: the rest is up to them.
  [ -z "$REPLACED" ] || exec bash scripts/local.sh up
  echo "ronin: si ya estaba corriendo, espera a que terminen las corridas en curso antes de cambiar (hasta 30 minutos)."
  if [ -n "$(compose ps -q ronin 2>/dev/null)" ]; then
    # While it stops, what it waits for (its drain, apps/api/jobs/stop.ts).
    compose logs -f --no-log-prefix --since 1s ronin 2>/dev/null | grep --line-buffered -E 'esperando a|no queda nada' &
    local shown=$!
    compose stop ronin
    kill "$shown" 2>/dev/null || true
    # Without it, bash says «Terminated» as if something had failed.
    wait "$shown" 2>/dev/null || true
  fi
  compose up -d
  # From the dashboard (scripts/updates.sh), nobody reads them.
  [ -z "${RONIN_UPDATING:-}" ] || return 0
  print_link
  print_next
}

# A Codex account's login (#921), in the /codex volume: the device code
# goes in the browser. Its file store, not a keyring the container lacks.
codex_login() {
  local account="${1:-default}"
  case "$account" in
    *[!a-z0-9-]* | '')
      echo "ronin: la cuenta va en minúsculas, números y guiones." >&2
      exit 2
      ;;
  esac
  local home="/codex/$account" first=0
  compose exec -T ronin test -f "$home/auth.json" || first=1
  compose exec -e CODEX_HOME="$home" ronin sh -c \
    'mkdir -p "$CODEX_HOME" && chmod 700 "$CODEX_HOME" && { [ -f "$CODEX_HOME/config.toml" ] || echo "cli_auth_credentials_store = \"file\"" > "$CODEX_HOME/config.toml"; } && codex login --device-auth'
  if [ "$first" = 1 ]; then
    compose exec -T ronin node dist/apps/cli/connections.js use-codex --account "$account" --codex-home "$home"
  else
    compose exec -T ronin node dist/apps/cli/connections.js signed-in --agent codex --account "$account"
  fi
}

case "${1:-up}" in
  up)
    case "${2:-}" in
      '' | --build) up "${2:-}" ;;
      *) echo "Uso: scripts/local.sh up [--build]" >&2; exit 2 ;;
    esac
    ;;
  update) up "${2:-latest}" ;;
  open) compose exec ronin node dist/apps/cli/open.js ;;
  logs) compose logs -f ronin ;;
  connections) compose exec ronin node dist/apps/cli/connections.js "${@:2}" ;;
  # Installs Claude Code if it isn't there yet (#1381).
  claude-token) compose exec ronin claude setup-token ;;
  codex-login) codex_login "${2:-}" ;;
  manifest)
    [ -n "${2:-}" ] || {
      echo "ronin: falta el repositorio: scripts/local.sh manifest <owner/name> [archivo | --quitar]" >&2
      exit 2
    }
    if [ "${3:-}" = "--quitar" ]; then
      compose exec -T ronin node dist/apps/cli/manifest.js "$2" --remove
    elif [ -n "${3:-}" ]; then
      compose exec -T ronin node dist/apps/cli/manifest.js "$2" <"$3"
    else
      compose exec ronin node dist/apps/cli/manifest.js "$2"
    fi
    ;;
  stop)
    echo "ronin: espera a que terminen las corridas en curso (hasta 30 minutos). Lo que esté en cola sigue cuando lo levantes."
    compose stop
    ;;
  *)
    sed -n '2,/^# The guide/p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac

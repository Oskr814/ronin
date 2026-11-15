#!/usr/bin/env bash
# ronin in personal mode (#503): on this machine, as you, with your own
# `gh auth token` and Claude account. Nothing else to set up: no GitHub App
# or OAuth App, no bot account, no webhooks, no tailnet.
#
#   scripts/local.sh [up]        sets it up the first time (asks only what's
#                                missing) and starts it, or starts it again
#   scripts/local.sh open        a new link to enter the dashboard
#   scripts/local.sh repos a/b   adds repos (owner/name, comma-separated)
#   scripts/local.sh logs        follows its log
#   scripts/local.sh connections [status | use-github-issues]
#                                its integrations, and choosing GitHub Issues
#   scripts/local.sh stop        stops it; what it knows stays in its volumes
#
# RONIN_PORT=<puerto> on the first start (3940 if not): kept in .env.personal.
# Stopping it, or starting it again over one that runs, waits for the runs
# going on (up to 30 minutes): they aren't cut off.
#
# What it keeps: .env.personal in this checkout (readable only by you), and
# the volumes of the compose project ronin-personal (compose.local.yml).
# The guide: https://oskr814.github.io/ronin/operar/modo-personal/
set -euo pipefail
# Where it was run from: a product repo's checkout, offered as the first repo.
CALLER="$PWD"
cd "$(dirname "$0")/.."

ENV_FILE=.env.personal
# --env-file: compose.local.yml takes the database password from it too.
compose() { docker compose -f compose.local.yml --env-file "$ENV_FILE" "$@"; }

need() {
  command -v "$1" >/dev/null 2>&1 || { echo "ronin: falta $1. $2" >&2; exit 1; }
}

get_env() { [ -f "$ENV_FILE" ] && sed -n "s/^$1=//p" "$ENV_FILE" | tail -1 || true; }

set_env() {
  local tmp
  tmp="$(mktemp "$ENV_FILE.XXXXXX")"
  { [ -f "$ENV_FILE" ] && grep -v "^$1=" "$ENV_FILE" || true; echo "$1=$2"; } > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
}

valid_repos() {
  local repo
  IFS=',' read -ra list <<< "$1"
  for repo in "${list[@]}"; do
    repo="$(echo "$repo" | tr -d '[:space:]')"
    [[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "ronin: \"$repo\" no es owner/nombre" >&2; return 1; }
  done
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
    echo "ronin: no vi el enlace todavía. Pedí uno con: scripts/local.sh open"
    return
  fi
  echo
  echo "Abrí el tablero (vale 10 minutos y una sola vez):"
  echo "  $link"
}

up() {
  need docker "Instalá Docker: https://docs.docker.com/get-docker/"
  need gh "Instalá la CLI de GitHub (https://cli.github.com) y entrá con: gh auth login"
  docker compose version >/dev/null 2>&1 || { echo "ronin: falta Docker Compose v2 (docker compose)." >&2; exit 1; }

  local token login
  token="$(gh auth token 2>/dev/null || true)"
  [ -n "$token" ] || { echo "ronin: gh no tiene una sesión. Entrá con: gh auth login" >&2; exit 1; }
  login="$(gh api user -q .login)"
  echo "ronin: vas a trabajar como $login (el token de tu gh)."

  [ -f "$ENV_FILE" ] || { (umask 077; : > "$ENV_FILE"); echo "ronin: creé $ENV_FILE (solo lo lees vos)."; }
  # Every start: the token gh has now, in case it changed.
  set_env RONIN_GITHUB_TOKEN "$token"
  # Another port, given once (RONIN_PORT=3941 scripts/local.sh): kept, as
  # compose reads it from the file every time after.
  [ -z "${RONIN_PORT:-}" ] || set_env RONIN_PORT "$RONIN_PORT"
  [ -n "$(get_env RONIN_PG_PASSWORD)" ] || set_env RONIN_PG_PASSWORD "$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
  # What opens the integrations' credentials in the base (#501): kept here,
  # never shown. Losing it is connecting GitHub and Claude again.
  [ -n "$(get_env RONIN_CONNECTIONS_KEY)" ] || set_env RONIN_CONNECTIONS_KEY "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"

  if [ -z "$(get_env RONIN_PERSONAL_REPOS)" ]; then
    local here repos
    here=""
    [ "$CALLER" = "$PWD" ] || here="$(git -C "$CALLER" remote get-url origin 2>/dev/null | sed -E 's#(git@github.com:|https://github.com/)##; s#\.git$##' || true)"
    read -r -p "¿Qué repos atiende ronin? (owner/nombre, separados por coma)${here:+ [$here]}: " repos
    repos="${repos:-$here}"
    [ -n "$repos" ] || { echo "ronin: hace falta al menos un repo." >&2; exit 1; }
    valid_repos "$repos"
    set_env RONIN_PERSONAL_REPOS "$repos"
  fi

  echo "ronin: si ya estaba corriendo, espera a que terminen las corridas en curso antes de cambiar (hasta 30 minutos)."
  compose up -d --build
  print_link
  echo
  echo "Si es la primera vez, falta tu cuenta de Claude: corré \`claude setup-token\` y pegá el token en el tablero, en Ajustes → Cuentas de Claude (la cuenta default)."
  echo "Para trabajar, abrí un issue en el tablero y elegí Delegar a ronin."
}

case "${1:-up}" in
  up) up ;;
  open) compose exec ronin node dist/apps/cli/open.js ;;
  repos)
    [ -n "${2:-}" ] || { echo "Uso: scripts/local.sh repos owner/nombre[,owner/otro]" >&2; exit 2; }
    valid_repos "$2"
    current="$(get_env RONIN_PERSONAL_REPOS)"
    set_env RONIN_PERSONAL_REPOS "${current:+$current,}$2"
    echo "ronin: espera a que terminen las corridas en curso antes de arrancar de nuevo (hasta 30 minutos)."
    compose up -d ronin
    echo "ronin: repos sumados. Los clona al arrancar."
    ;;
  logs) compose logs -f ronin ;;
  connections) compose exec ronin node dist/apps/cli/connections.js "${@:2}" ;;
  stop)
    echo "ronin: espera a que terminen las corridas en curso (hasta 30 minutos). Lo que esté en cola sigue cuando lo levantes."
    compose stop
    ;;
  *)
    sed -n '2,/^# The guide/p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac

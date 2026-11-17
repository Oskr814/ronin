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
#   scripts/local.sh connections [status | use-github-issues | next]
#                                its integrations, choosing GitHub Issues, and
#                                the steps left for it to take work
#   scripts/local.sh stop        stops it; what it knows stays in its volumes
#
# RONIN_PORT=<puerto> on the first start (3940 if not): kept in .env.personal.
# The same with RONIN_PREVIEW_PORTS=<desde>-<hasta>, the previews' ports on
# 127.0.0.1 (20000-20009 if not), if something of yours already uses those.
# Stopping it, or starting it again over one that runs, waits for the runs
# going on (up to 30 minutes): they aren't cut off.
#
# What it keeps: .env.personal in this checkout (readable only by you), and
# the volumes of the compose project ronin-personal (compose.local.yml).
# Your gh token isn't written there (#501): each start hands it to the
# container, and ronin keeps it sealed in its code connection.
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

unset_env() {
  [ -f "$ENV_FILE" ] && grep -q "^$1=" "$ENV_FILE" || return 0
  local tmp
  tmp="$(mktemp "$ENV_FILE.XXXXXX")"
  grep -v "^$1=" "$ENV_FILE" > "$tmp" || true
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
}

# The token gh has now, for compose to hand to the container
# (compose.local.yml): in the environment of this run, never in a file.
gh_token() {
  RONIN_GITHUB_TOKEN="$(gh auth token 2>/dev/null || true)"
  [ -n "$RONIN_GITHUB_TOKEN" ] || { echo "ronin: gh no tiene una sesión. Para entrar: gh auth login" >&2; exit 1; }
  export RONIN_GITHUB_TOKEN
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
    echo "ronin: no vi el enlace todavía. Para pedir uno: scripts/local.sh open"
    return
  fi
  echo
  echo "Abre el tablero (el enlace vale 10 minutos y una sola vez):"
  echo "  $link"
}

# What's left for it to take work (#501): issues, code and an agent. On a
# first start the workspace comes out of the first import of the repos, so
# it waits for it a while (exit 3 until then).
print_next() {
  local out="" code=0
  for _ in $(seq 1 60); do
    code=0
    out="$(compose exec -T ronin node dist/apps/cli/connections.js next 2>/dev/null)" || code=$?
    [ "$code" = 3 ] || break
    sleep 3
  done
  echo
  if [ "$code" != 0 ] && [ "$code" != 3 ]; then
    echo "ronin: no pude ver qué le falta. Para verlo: scripts/local.sh connections"
    return
  fi
  echo "$out" | sed 's/^/- /'
}

up() {
  need docker "Instalá Docker: https://docs.docker.com/get-docker/"
  need gh "Instala la CLI de GitHub (https://cli.github.com) y entra con: gh auth login"
  docker compose version >/dev/null 2>&1 || { echo "ronin: falta Docker Compose v2 (docker compose)." >&2; exit 1; }

  local login
  gh_token
  login="$(gh api user -q .login)"
  echo "ronin: vas a trabajar como $login (el token de tu gh)."

  [ -f "$ENV_FILE" ] || { (umask 077; : > "$ENV_FILE"); echo "ronin: creé $ENV_FILE (solo lo puedes leer tú)."; }
  # Before #501 the token was kept here: now it goes sealed in the base.
  unset_env RONIN_GITHUB_TOKEN
  # Another port, given once (RONIN_PORT=3941 scripts/local.sh): kept, as
  # compose reads it from the file every time after.
  [ -z "${RONIN_PORT:-}" ] || set_env RONIN_PORT "$RONIN_PORT"
  if [ -n "${RONIN_PREVIEW_PORTS:-}" ]; then
    [[ "$RONIN_PREVIEW_PORTS" =~ ^[0-9]+-[0-9]+$ ]] || { echo "ronin: RONIN_PREVIEW_PORTS va como desde-hasta, por ejemplo 20000-20009." >&2; exit 1; }
    set_env RONIN_PREVIEW_PORTS "$RONIN_PREVIEW_PORTS"
  fi
  [ -n "$(get_env RONIN_PG_PASSWORD)" ] || set_env RONIN_PG_PASSWORD "$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
  # What opens the integrations' credentials in the base (#501): kept here,
  # never shown. Losing it is connecting GitHub and Claude again.
  [ -n "$(get_env RONIN_CONNECTIONS_KEY)" ] || set_env RONIN_CONNECTIONS_KEY "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"

  if [ -z "$(get_env RONIN_PERSONAL_REPOS)" ]; then
    local here repos
    here=""
    [ "$CALLER" = "$PWD" ] || here="$(git -C "$CALLER" remote get-url origin 2>/dev/null | sed -E 's#(git@github.com:|https://github.com/)##; s#\.git$##' || true)"
    read -r -p "¿Qué repositorios atiende ronin? (owner/nombre, separados por coma)${here:+ [$here]}: " repos
    repos="${repos:-$here}"
    [ -n "$repos" ] || { echo "ronin: hace falta al menos un repositorio." >&2; exit 1; }
    valid_repos "$repos"
    set_env RONIN_PERSONAL_REPOS "$repos"
  fi

  echo "ronin: si ya estaba corriendo, espera a que terminen las corridas en curso antes de cambiar (hasta 30 minutos)."
  compose up -d --build
  print_link
  print_next
}

case "${1:-up}" in
  up) up ;;
  open) compose exec ronin node dist/apps/cli/open.js ;;
  repos)
    [ -n "${2:-}" ] || { echo "Uso: scripts/local.sh repos owner/nombre[,owner/otro]" >&2; exit 2; }
    valid_repos "$2"
    current="$(get_env RONIN_PERSONAL_REPOS)"
    set_env RONIN_PERSONAL_REPOS "${current:+$current,}$2"
    gh_token
    echo "ronin: espera a que terminen las corridas en curso antes de arrancar de nuevo (hasta 30 minutos)."
    compose up -d ronin
    echo "ronin: repositorios sumados. Los clona al arrancar."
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

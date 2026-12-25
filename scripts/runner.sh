#!/usr/bin/env bash
# This machine as a runner of a workspace (#1340). The command to join comes
# from Ajustes → Workspaces → Runners:
#   scripts/runner.sh join <url> <código> [versión | --build]
#                                           downloads the image, joins and starts
#   scripts/runner.sh update [versión | --build]
#                                           changes the image and starts again
#   scripts/runner.sh pause | resume        stops or starts taking work
#   scripts/runner.sh status                whether it's connected
#   scripts/runner.sh stop                  turns it off; `start` turns it on
# The version (#1381) is the central node's: without saying it, the last one
# published, or the one scripts/install.sh installed. It's kept in .env.runner. With --build, this checkout's.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# -p: whatever COMPOSE_PROJECT_NAME says, never the central node's project.
ENV_FILE=.env.runner
compose() {
  if [ -f "$ENV_FILE" ]; then
    docker compose -p ronin-runner -f compose.runner.yml --env-file "$ENV_FILE" "$@"
  else
    docker compose -p ronin-runner -f compose.runner.yml "$@"
  fi
}
# shellcheck source=scripts/image.sh
. scripts/image.sh
ronin() { compose run --rm --no-deps -T runner remote-runner "$@"; }

# It has no database to check.
set_image() {
  if [ "$1" = --build ]; then use_build; else use_version "$1" new; fi
  prepare_image runner
}
# The version came with its own scripts: it starts over with them.
again() { [ -z "$REPLACED" ] || exec bash scripts/runner.sh "$@"; }

case "${1:-}" in
  join)
    [ $# -eq 3 ] || [ $# -eq 4 ] || { echo 'Uso: scripts/runner.sh join <url> <código> [versión | --build]' >&2; exit 2; }
    set_image "${4:-$(first_version)}"
    again "$@"
    ronin join "$2" "$3"
    compose up -d runner
    ;;
  update)
    set_image "${2:-latest}"
    again "$@"
    compose up -d runner
    ;;
  pause | resume | status) ronin "$1" ;;
  start) compose up -d runner ;;
  stop) compose stop runner ;;
  *)
    echo 'Uso: scripts/runner.sh join <url> <código> [versión | --build] | update [versión | --build] | pause | resume | status | start | stop' >&2
    exit 2
    ;;
esac

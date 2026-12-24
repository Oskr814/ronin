#!/usr/bin/env bash
# This machine as a runner of a workspace (#1340). The command to join comes
# from Ajustes → Workspaces → Runners:
#   scripts/runner.sh join <url> <código>   builds the image, joins and starts
#   scripts/runner.sh pause | resume        stops or starts taking work
#   scripts/runner.sh status                whether it's connected
#   scripts/runner.sh stop                  turns it off; `start` turns it on
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# -p: whatever COMPOSE_PROJECT_NAME says, never the central node's project.
compose() { docker compose -p ronin-runner -f compose.runner.yml "$@"; }
ronin() { compose run --rm --no-deps -T runner remote-runner "$@"; }

case "${1:-}" in
  join)
    [ $# -eq 3 ] || { echo 'Uso: scripts/runner.sh join <url> <código>' >&2; exit 2; }
    compose build runner
    ronin join "$2" "$3"
    compose up -d runner
    ;;
  pause | resume | status) ronin "$1" ;;
  start) compose up -d runner ;;
  stop) compose stop runner ;;
  *)
    echo 'Uso: scripts/runner.sh join <url> <código> | pause | resume | status | start | stop' >&2
    exit 2
    ;;
esac

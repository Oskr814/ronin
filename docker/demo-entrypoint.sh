#!/usr/bin/env bash
# The demo's entrypoint (#1018): checks that nothing real is in the
# environment, points git at the simulator and hands over to ronin's own
# entrypoint. The container runs as root, so the config is system-wide: the
# agents' users (each with its own HOME) read it too.
set -euo pipefail
cd /app

node dist/apps/cli/demo-guard.js || exit 1

: "${SIM_GIT_URL:?La demo no arranca: SIM_GIT_URL falta (la dirección git del simulador)}"
git config --system url."$SIM_GIT_URL/".insteadOf https://github.com/

exec ronin-entrypoint "$@"

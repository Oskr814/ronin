#!/bin/sh
# The `claude` and the `codex` of ronin's image (#1381): the agent's program isn't in the
# image, ronin downloads it (src/platform/agents/program/). This runs the
# version of agents.json, and in a terminal without it, offers to install it.
# exec: the program keeps this process's pid.
set -eu
kind="$(basename "$0")"
version="$(jq -r --arg kind "$kind" '.[$kind].version' /app/agents.json)"
case "$(uname -m)" in aarch64) arch=arm64 ;; *) arch=x64 ;; esac
bin="$(jq -r --arg kind "$kind" --arg arch "$arch" '.[$kind].builds[$arch].bin' /app/agents.json)"

for dir in "${RONIN_AGENTS_DIR:-/agents}" /usr/local/lib/ronin-agents; do
  [ -x "$dir/$kind/$version/$bin" ] && exec "$dir/$kind/$version/$bin" "$@"
done

if [ "$(id -u)" = 0 ] && [ -t 0 ] && [ -t 2 ]; then
  why=""
  [ "${1:-}" = setup-token ] && why="para sacar el token"
  [ "${1:-}" = login ] && why="para iniciar sesión"
  node /app/dist/apps/cli/agent-program.js "$kind" --ask "$why" >&2
  exec "${RONIN_AGENTS_DIR:-/agents}/$kind/$version/$bin" "$@"
fi

echo "$kind $version no está instalado. Se instala en el tablero, en Ajustes → Workspaces." >&2
exit 127

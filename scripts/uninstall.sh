#!/usr/bin/env bash
# Takes ronin out of this machine: the service that updates it, its
# containers and its images. What it knows stays, and it can be started again.
#   scripts/uninstall.sh           says what goes and what stays, and asks
#   scripts/uninstall.sh --data    also its data: the database, the copies of
#                                  the repos, the sessions of Claude and Codex,
#                                  and the .env with its credentials
#   … --yes                        without asking
# With more than one installation in this folder, which:
#   … --server | --personal | --runner
# The backups and the folder itself are never deleted.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

usage() { echo "Uso: scripts/uninstall.sh [--data] [--yes] [--server | --personal | --runner]" >&2; exit 2; }
fail() { echo "ronin: $1" >&2; exit 1; }

DATA=false YES=false which=""
for arg in "$@"; do
  case "$arg" in
    --data) DATA=true ;;
    --yes) YES=true ;;
    --server | --personal | --runner) [ -z "$which" ] || usage; which="$arg" ;;
    *) usage ;;
  esac
done

# shellcheck source=scripts/image.sh
. scripts/image.sh
choose_installation "$which" || exit 2
[ -f "$ENV_FILE" ] || fail "aquí no hay una instalación: falta $ENV_FILE."
docker info >/dev/null 2>&1 || fail "Docker no responde. Puede estar apagado, o tu usuario no tiene permiso para usarlo."

PROJECT="$(compose config | sed -n 's/^name: //p')"
[ -n "$PROJECT" ] || fail "no se pudo leer la configuración de la instalación."
OF_PROJECT="label=com.docker.compose.project=$PROJECT"
BOX="$(updates_folder)"

# Docker knows an installation by its project's name, not by its folder: from
# another copy, this would take out the one that runs from the first.
where="$(docker ps -a --filter "$OF_PROJECT" --format '{{.Label "com.docker.compose.project.working_dir"}}')"
while IFS= read -r folder; do
  if [ -d "$folder" ] && [ "$(cd "$folder" && pwd -P)" != "$(pwd -P)" ]; then
    fail "la instalación que hay en esta máquina es la de $folder. Hay que correrlo desde ahí. No se borró nada."
  fi
done <<< "$where"

if [ -n "$(find "$BOX/status.json" -mmin -2 2>/dev/null)" ] && grep -q '"state":"going"' "$BOX/status.json"; then
  fail "hay una actualización en curso. Se puede volver a intentar cuando termine."
fi

volumes="$(docker volume ls -q --filter "$OF_PROJECT")"

# --- What goes and what stays ---

echo "Se va a quitar la instalación de $PWD ($ENV_FILE):"
echo "  - sus contenedores y las imágenes de ronin que nadie más usa"
[ ! -f "$BOX/enabled" ] || echo "  - el servicio de las actualizaciones"
if $DATA; then
  if [ "$MODE" = runner ]; then
    echo "  - sus datos: la credencial de esta máquina, las copias de los repositorios y sus entornos"
  else
    echo "  - sus datos: la base, los archivos, las copias de los repositorios con lo que no se subió a GitHub, y las sesiones de Claude y Codex"
  fi
  echo "  - $ENV_FILE, con sus credenciales"
  [ -z "$volumes" ] || printf '%s\n' "Volúmenes que se borran:" "${volumes//$'\n'/, }"
  echo
  echo "Los datos borrados no se pueden recuperar."
  if [ "$MODE" = server ]; then
    last="$(find backups -maxdepth 1 -type d -name '20??-??-??' 2>/dev/null | sort | tail -1 || true)"
    if [ -n "$last" ]; then
      echo "El último respaldo es $last, que no se borra."
    else
      echo "No hay ningún respaldo en backups/. Para hacer uno: scripts/backup.sh"
    fi
  fi
else
  echo
  echo "Sus datos y $ENV_FILE se quedan. Para borrarlos también: --data"
fi
echo "Si hay corridas en curso, se espera a que terminen."
echo

if ! $YES; then
  [ -t 0 ] || fail "hace falta confirmarlo en una terminal, o agregar --yes. No se borró nada."
  if $DATA; then
    read -r -p "Para seguir, escribe borrar: " answer || true
    [ "$answer" = borrar ] || fail "no se borró nada."
  else
    read -r -p "¿Seguir? [s/N] " answer || true
    [[ "$answer" =~ ^[sS]([iI]|í|Í)?$ ]] || fail "no se borró nada."
  fi
fi

# --- Taking it out ---

# Before what it would start again.
if [ -f "$BOX/enabled" ]; then
  bash scripts/updates.sh disable "--$MODE" >/dev/null || fail "no se pudo quitar el servicio de las actualizaciones. Lo demás sigue como estaba."
fi

built="$(compose config --images | grep '^ronin:' | sort -u || true)"
if $DATA; then
  compose down --volumes
  # Those of an older version, which the compose file no longer names.
  for volume in $(docker volume ls -q --filter "$OF_PROJECT"); do docker volume rm "$volume" >/dev/null; done
else
  compose down
fi

# Docker refuses the ones a container still uses: another installation's.
for image in $(docker image ls --format '{{.Repository}}:{{.Tag}}' "$RONIN_REGISTRY" | grep -v '<none>') $built; do
  docker image rm "$image" >/dev/null 2>&1 || true
done

if $DATA; then
  rm -f "$ENV_FILE" "$BOX.log"
  rm -rf "${BOX:?}" 2>/dev/null || echo "ronin: no se pudo borrar $PWD/$BOX. Se puede borrar a mano."
fi

echo
echo "ronin: listo."
if ! $DATA; then
  version="$(image_version)"
  case "$MODE" in
    personal) again="scripts/local.sh" ;;
    runner) again="scripts/runner.sh update ${version:---build}" ;;
    *) if [ -n "$version" ]; then again="docker pull $RONIN_REGISTRY:$version && docker compose up -d"; else again="docker compose up -d --build"; fi ;;
  esac
  echo "Para volver a levantarlo, con lo que tenía: $again"
  exit 0
fi

echo "La carpeta $PWD sigue ahí$([ ! -d backups ] || echo ', con los respaldos'). Si ya no hace falta, se puede borrar a mano."
case "$MODE" in
  runner) echo "Queda quitarlo del tablero: Ajustes → Workspaces → Runners → Detalles → Quitar." ;;
  personal) echo "Queda revocar en GitHub el token o la GitHub App que usaba, y su acceso a Linear o JIRA si lo tenía." ;;
  *) echo "Queda, fuera de esta máquina: revocar en GitHub el token o la GitHub App y borrar los webhooks de los repositorios, quitar sus nodos en la consola de Tailscale, y revocar su acceso a Linear o JIRA si lo tenía." ;;
esac

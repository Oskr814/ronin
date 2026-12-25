#!/usr/bin/env bash
# Restores a backup of scripts/backup.sh into this Docker Compose
# installation (#235, stage 5): the database, the data volume and, if this
# checkout doesn't have one, the .env. Replaces what's there.
#   scripts/restore.sh <backups/YYYY-MM-DD> --identity <key> [--yes] [--env]
#     --identity  the age private key the backup was encrypted for (or
#                 BACKUP_AGE_IDENTITY); not needed for an old unencrypted one
#     --yes       doesn't ask for confirmation
#     --env       takes the backup's .env even if there's one already
# Then `docker compose up -d` and a `claude login` per account.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

ENV_FILE=.env
compose() { docker compose "$@"; }
# shellcheck source=scripts/image.sh
. scripts/image.sh

src="" yes=false take_env=false identity="${BACKUP_AGE_IDENTITY:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --yes) yes=true ;;
    --env) take_env=true ;;
    --identity) identity="${2:?--identity lleva la ruta de la clave}"; shift ;;
    *) src="$1" ;;
  esac
  shift
done
# An encrypted backup (*.age) is read through age with the private key; an
# old one, from before they were encrypted, as it is.
if [ -n "$src" ] && [ -f "$src/ronin.dump.age" ] && [ -f "$src/files.tar.gz.age" ]; then
  if [ -z "$identity" ] || [ ! -f "$identity" ]; then
    echo "restaurar: el respaldo está cifrado; --identity <clave privada de age>" >&2
    exit 1
  fi
  command -v age >/dev/null || { echo "restaurar: falta age en esta máquina (apt install age)" >&2; exit 1; }
  ext=.age
  open_file() { age -d -i "$identity" "$1"; }
elif [ -n "$src" ] && [ -f "$src/ronin.dump" ] && [ -f "$src/files.tar.gz" ]; then
  ext=""
  open_file() { cat "$1"; }
else
  echo "Uso: $0 <carpeta del respaldo> --identity <clave privada de age> [--yes] [--env]" >&2
  exit 1
fi
src="$(cd "$src" && pwd)"

# Before anything is replaced: every file opens with this key, whole.
for f in "$src/ronin.dump$ext" "$src/files.tar.gz$ext" ${ext:+"$src/env$ext"}; do
  [ -f "$f" ] || continue
  open_file "$f" > /dev/null || { echo "restaurar: $f no se puede abrir con esa clave" >&2; exit 1; }
done

if [ "$yes" != true ]; then
  read -r -p "Esto reemplaza la base y los archivos de esta instalación con $src. ¿Seguir? [s/N] " answer
  [[ "$answer" =~ ^[sS]$ ]] || exit 1
fi

# The .env first: Postgres starts with its password.
if [ -f "$src/env$ext" ] && { [ ! -s .env ] || [ "$take_env" = true ]; }; then
  (umask 077 && open_file "$src/env$ext" > .env.restoring)
  mv .env.restoring .env
  echo "restaurar: .env del respaldo"
elif [ -f "$src/env$ext" ] && ! open_file "$src/env$ext" | cmp -s - .env; then
  echo "restaurar: .env es distinto del respaldo y se queda como está (--env para tomar el del respaldo)"
fi

# The version in .env, downloaded, or this checkout, built (scripts/image.sh).
# A pinned image (RONIN_IMAGE_TAG=live-…) is the version to go back to:
# restored as it is, not built over with this checkout's code.
tag="${RONIN_IMAGE_TAG:-$(grep -s '^RONIN_IMAGE_TAG=' .env | cut -d= -f2- || true)}"
if [ -z "$(image_version)" ] && [[ "$tag" == live-* ]] && docker image inspect "ronin:$tag" >/dev/null 2>&1; then
  echo "restaurar: con la imagen fijada ronin:$tag, sin construir"
else
  # A backup of one that built its own, in an installation that can't: on the
  # version this one was installed with.
  [ -n "$(image_version)" ] || [ -f Dockerfile ] || [ ! -s VERSION ] || env_write RONIN_VERSION "$(cat VERSION)"
  prepare_image ronin
fi
# Nothing may write while it's replaced. The runner waits for its runs.
echo "restaurar: frenando ronin; si hay corridas en curso, espera a que terminen (hasta 45 minutos)"
docker compose stop ronin runner 2>/dev/null || true
docker compose up -d --wait postgres

echo "restaurar: la base"
# Emptied first: the backup doesn't know the tables a newer version added, and
# one left behind breaks the next update, which creates it again. All in one
# transaction, committed only if the backup was read whole: if anything fails,
# the database stays as it was.
open_file "$src/ronin.dump$ext" | docker compose exec -T -e PGOPTIONS='-c client_min_messages=warning' postgres sh -c '
  set -o pipefail
  {
    echo "begin; drop schema public cascade; create schema public authorization pg_database_owner; grant usage on schema public to public; comment on schema public is '\''standard public schema'\'';"
    pg_restore --no-owner -f - && echo "commit;"
  } | psql -q -o /dev/null -v ON_ERROR_STOP=1 -U ronin -d ronin
' || { echo "restaurar: no se pudo restaurar la base. Quedó como estaba, y ronin, detenido." >&2; exit 1; }

echo "restaurar: los archivos"
open_file "$src/files.tar.gz$ext" | docker compose run --rm --no-deps -T --entrypoint sh init -c 'find /data -mindepth 1 -delete && tar -xzf - -C /data'

cat <<'EOF'
Listo. Para levantar ronin:
  docker compose up -d
Al arrancar clona los repositorios de repos.json y pone la base al día. Después, un
login de Claude por cuenta:
  docker compose exec ronin claude
EOF

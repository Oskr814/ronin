#!/usr/bin/env bash
# Backs up a Docker Compose installation of ronin (#235, stage 5) into
# <dest>/<YYYY-MM-DD>/, each file but the manifest encrypted with age for
# BACKUP_AGE_RECIPIENTS (public keys, in .env): whoever gets hold of the
# backups can't open them without a private key kept off this machine.
# Nothing of it is written unencrypted, not even for a moment.
#   ronin.dump.age      the database (pg_dump, custom format)
#   files.tar.gz.age    the data volume (ronin-files): repos.json, the
#                       portal's images, the meetings' notes, the runs'
#                       transcripts, logs…
#   env.age             the .env, with its secrets
#   manifest            when, and which version of ronin
# Not backed up: the repos volume and Docker's (they rebuild themselves), nor
# the Claude accounts (each installation does its own `claude login`).
#
#   scripts/backup.sh [dest]        dest: BACKUP_DIR in .env, or ./backups
#   scripts/backup.sh --prune dir   only the retention
# Needs `age` on this machine. Without BACKUP_AGE_RECIPIENTS it refuses:
# an unencrypted copy of the database and the .env opens every token
# ronin keeps.
# Keeps the last 7 daily backups and, before them, the newest of each of 4
# weeks. One per day: a second run the same day replaces it. Daily, from the
# host's cron:
#   15 3 * * * cd /ruta/a/ronin && scripts/backup.sh >> backups/backup.log 2>&1
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/.."

KEEP_DAILY=7
KEEP_WEEKLY=4

# The ISO week of a day (YYYY-MM-DD): GNU's date, or macOS's.
iso_week() {
  date -d "$1" +%G-%V 2>/dev/null || date -j -f %Y-%m-%d "$1" +%G-%V
}

# The backups of `dir`, newest first: the first KEEP_DAILY stay, and after
# them the newest of each ISO week not seen yet, up to KEEP_WEEKLY. The rest go.
prune() {
  local dir="$1" daily=0 weekly=0 seen=" " name week
  for name in $(ls -1 "$dir" | grep -E '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' | sort -r); do
    week="$(iso_week "$name")"
    if [ "$daily" -lt "$KEEP_DAILY" ]; then
      daily=$((daily + 1))
      seen="$seen$week "
    elif [[ "$seen" != *" $week "* && "$weekly" -lt "$KEEP_WEEKLY" ]]; then
      weekly=$((weekly + 1))
      seen="$seen$week "
    else
      rm -rf "${dir:?}/$name"
      echo "respaldo: borrado $name"
    fi
  done
}

if [ "${1:-}" = "--prune" ]; then
  prune "${2:?Uso: $0 --prune <carpeta>}"
  exit 0
fi

recipients="${BACKUP_AGE_RECIPIENTS:-$(grep -s '^BACKUP_AGE_RECIPIENTS=' .env | cut -d= -f2- || true)}"
if [ -z "$recipients" ]; then
  echo "respaldo: falta BACKUP_AGE_RECIPIENTS en .env, la clave pública de age con la que se cifra (age-keygen; la privada, fuera de esta máquina)" >&2
  exit 1
fi
if ! command -v age >/dev/null; then
  echo "respaldo: falta age en esta máquina (apt install age)" >&2
  exit 1
fi
age_args=()
for recipient in $recipients; do age_args+=(-r "$recipient"); done
encrypt() { age "${age_args[@]}" -o "$1"; }

dest="${1:-${BACKUP_DIR:-$(grep -s '^BACKUP_DIR=' .env | cut -d= -f2- || true)}}"
dest="${dest:-backups}"
mkdir -p "$dest"
dest="$(cd "$dest" && pwd)"
stamp="$(date +%F)"
partial="$dest/.$stamp.partial"
rm -rf "$partial"
mkdir -m 700 "$partial"

if [ -z "$(docker compose ps -q postgres)" ]; then
  echo "respaldo: Postgres no está corriendo (docker compose up -d postgres)" >&2
  exit 1
fi

# Without the values of the previews' variables (#1162): they go with their
# preview, and no copy outlives it.
docker compose exec -T postgres pg_dump -U ronin -Fc --exclude-table-data=preview_vars ronin | encrypt "$partial/ronin.dump.age"
docker compose run --rm --no-deps -T --entrypoint tar init -czf - -C /data . | encrypt "$partial/files.tar.gz.age"
if [ -f .env ]; then
  encrypt "$partial/env.age" < .env
fi
{
  echo "fecha: $(date -Iseconds)"
  echo "ronin: $(git rev-parse --short HEAD 2>/dev/null || echo desconocido)"
  version="$(grep -s '^RONIN_VERSION=' .env | cut -d= -f2- || true)"
  [ -z "$version" ] || echo "version: $version"
  echo "imagen: $(docker compose images -q ronin 2>/dev/null | head -1)"
} > "$partial/manifest"

rm -rf "${dest:?}/$stamp"
mv "$partial" "$dest/$stamp"
echo "respaldo: $dest/$stamp ($(du -sh "$dest/$stamp" | cut -f1))"
prune "$dest"

#!/usr/bin/env bash
# Which image of ronin an installation runs (#1381). Sourced by the scripts
# that start one, with `compose` and ENV_FILE already set.
#   RONIN_VERSION in ENV_FILE   a published version, downloaded:
#                               ghcr.io/oskr814/ronin:<version>
#   without it                  the image built from this checkout,
#                               ronin:<RONIN_IMAGE_TAG>
# The compose files choose the same way. A new installation starts on the
# last version published; one that builds its own keeps building it until
# it's asked to change.
# One made with scripts/install.sh has no Dockerfile: it can't build, and its
# compose files and scripts are those of its version, kept in VERSION.
RONIN_REGISTRY=ghcr.io/oskr814/ronin
RONIN_RELEASES=https://github.com/Oskr814/ronin/releases

env_value() {
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -1
}

# Writes KEY=value in its place, or at the end; without a value, takes it
# out. The new file replaces the old one whole: it has every secret of the
# installation.
env_write() {
  local tmp
  tmp="$(mktemp "$ENV_FILE.XXXXXX")"
  if [ -f "$ENV_FILE" ]; then
    awk -v key="$1" -v value="$2" '
      index($0, key "=") == 1 { if (value != "" && !done) print key "=" value; done = 1; next }
      { print }
      END { if (value != "" && !done) print key "=" value }
    ' "$ENV_FILE" > "$tmp"
  else
    printf '%s=%s\n' "$1" "$2" > "$tmp"
  fi
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
}

# Each installation's own, as its file: .env's is updates, .env.personal's updates-personal.
updates_folder() { local kind="${ENV_FILE#.env}"; echo "updates${kind/./-}"; }

# Which installation of this folder a script works on (scripts/updates.sh,
# scripts/uninstall.sh): the one of the flag, or the only one there is. Sets
# MODE, ENV_FILE, SERVICE (the container that has to start) and compose. Fails
# with 3 on another flag, and with 2, saying it, when there's more than one.
# shellcheck disable=SC2034
choose_installation() {
  case "${1:-}" in
    --server | --personal | --runner) MODE="${1#--}" ;;
    '')
      MODE="$([ ! -f .env ] || echo server; [ ! -f .env.personal ] || echo personal; [ ! -f .env.runner ] || echo runner)"
      MODE="${MODE:-server}"
      if [[ "$MODE" == *$'\n'* ]]; then
        echo "ronin: en esta carpeta hay más de una instalación. Hace falta decir cuál: --server (.env), --personal (.env.personal) o --runner (.env.runner)." >&2
        return 2
      fi
      ;;
    *) return 3 ;;
  esac

  SERVICE=ronin
  case "$MODE" in
    runner)
      ENV_FILE=.env.runner
      SERVICE=runner
      compose() { docker compose -p ronin-runner -f compose.runner.yml --env-file "$ENV_FILE" "$@"; }
      ;;
    personal)
      ENV_FILE=.env.personal
      compose() { docker compose -f compose.local.yml --env-file "$ENV_FILE" "$@"; }
      ;;
    *)
      ENV_FILE=.env
      compose() { docker compose "$@"; }
      ;;
  esac
}

# What compose will use: the environment wins over the file.
image_version() { echo "${RONIN_VERSION:-$(env_value RONIN_VERSION)}"; }

latest_version() {
  local url
  url="$(curl -fsSL --max-time "${1:-20}" -o /dev/null -w '%{url_effective}' "$RONIN_RELEASES/latest" 2>/dev/null)" || return 1
  version_ok "${url##*/}" && echo "${url##*/}"
}

version_ok() { [[ "$1" =~ ^v[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9]+$ ]]; }

# The version asked for, or the last one published: downloaded, and its name
# in WANTED.
download_version() {
  WANTED="${1:-latest}"
  if [ "$WANTED" = latest ] && ! WANTED="$(latest_version)"; then
    echo "ronin: no se pudo ver cuál es la última versión en $RONIN_RELEASES. Se puede volver a intentar, o decir cuál." >&2
    return 1
  fi
  version_ok "$WANTED" || { echo "ronin: «$WANTED» no es una versión: van como v2026.12.24-1. Están en $RONIN_RELEASES" >&2; return 1; }
  docker image inspect "$RONIN_REGISTRY:$WANTED" >/dev/null 2>&1 && return 0
  echo "ronin: descargando la versión $WANTED"
  docker pull "$RONIN_REGISTRY:$WANTED" || { echo "ronin: no se pudo descargar la versión $WANTED. Una recién publicada tarda unos minutos en estar lista." >&2; return 1; }
  check_origin "$WANTED"
}

# What was downloaded was built by this repository's publish.yml from that
# version's tag: neither someone else's image nor an older version under a
# newer name. It needs a gh with `attestation` and a session; without them,
# it says it wasn't checked.
# The signature keeps the owner's name as it was written that day, and gh
# compares it exactly: Oskr814 and oskr814 are the same account.
can_check_origin() { gh attestation --help >/dev/null 2>&1 && gh auth status --hostname github.com >/dev/null 2>&1; }

check_origin() {
  local digest
  if ! can_check_origin; then
    echo "ronin: la firma de la imagen queda sin comprobar: hace falta gh, en una versión reciente y con la sesión iniciada."
    return 0
  fi
  digest="$(grep -m1 "^$RONIN_REGISTRY@" < <(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$RONIN_REGISTRY:$1" 2>/dev/null) || true)"
  if [ -n "$digest" ] && gh attestation verify "oci://$digest" --repo Oskr814/ronin \
    --cert-identity-regex "^https://github\.com/(?i:oskr814)/ronin/\.github/workflows/publish\.yml@refs/tags/${1//./\\.}\$" \
    --source-ref "refs/tags/$1" >/dev/null; then
    echo "ronin: la imagen es la que publicó Oskr814/ronin como $1"
    return 0
  fi
  docker image rm "$RONIN_REGISTRY:$1" >/dev/null 2>&1 || true
  echo "ronin: no se pudo comprobar que la imagen sea la versión $1 publicada por Oskr814/ronin. Se descartó." >&2
  return 1
}

# An older ronin doesn't start on a database that a newer one changed. Said
# before touching what runs: every migration the database has must be in the
# version's image.
version_fits() {
  local has applied known missing
  compose up -d --no-recreate --wait postgres >/dev/null || return 1
  has="$(compose exec -T postgres psql -U ronin -d ronin -Atc "select to_regclass('public.kysely_migration') is not null")" || return 1
  [ "$has" = t ] || return 0
  applied="$(compose exec -T postgres psql -U ronin -d ronin -Atc 'select name from kysely_migration')" || return 1
  known="$(docker run --rm --entrypoint node "$RONIN_REGISTRY:$1" --input-type=module -e \
    "const { migrations } = await import('/app/dist/platform/db/migrations/index.js'); console.log(Object.keys(migrations).join('\n'))")" || return 1
  missing="$(grep -vxF "$known" <<< "$applied" || true)"
  [ -z "$missing" ] && return 0
  echo "ronin: la base es de un ronin más nuevo que $1, que no la entiende. No se cambió nada." >&2
  echo "ronin: hace falta una versión más nueva, o restaurar un respaldo de esa versión (scripts/restore.sh)." >&2
  return 1
}

# Goes to a published version: downloaded and checked first, and only then
# written down. `new`: a new installation, without a database to check.
use_version() {
  download_version "$1" || return 1
  [ "${2:-}" = new ] || version_fits "$WANTED" || return 1
  env_write RONIN_VERSION "$WANTED"
  unset RONIN_VERSION
}

# Back to the image built from this checkout.
use_build() {
  if [ ! -f Dockerfile ]; then
    echo "ronin: aquí no está el código para construir la imagen. Hace falta una copia del repositorio." >&2
    return 1
  fi
  [ ! -f "$ENV_FILE" ] || env_write RONIN_VERSION ''
  unset RONIN_VERSION
}

# The version a new installation starts on: the one its files came with.
first_version() { if [ -s VERSION ]; then cat VERSION; else echo latest; fi; }

# The compose files and the scripts of version $1, taken out of its image, in
# an installation without the repository; REPLACED says they changed. Each one
# is renamed into place, so a script that's running keeps reading its own. A
# version from before the image had them leaves the ones there are.
REPLACED=""
sync_files() {
  local new file
  [ ! -f Dockerfile ] && [ "$(cat VERSION 2>/dev/null || true)" != "$1" ] || return 0
  new="$(mktemp -d ./.ronin.XXXXXX)"
  if ! docker run --rm --network none --entrypoint sh "$RONIN_REGISTRY:$1" -c '[ ! -d /app/install ] || tar -C /app/install -cf - .' > "$new.tar" \
    || { [ -s "$new.tar" ] && ! tar -xf "$new.tar" -C "$new"; }; then
    rm -rf "$new" "$new.tar"
    echo "ronin: no se pudieron sacar los archivos de la versión $1. Los que hay quedan como estaban." >&2
    return 1
  fi
  if [ -s "$new.tar" ]; then
    mkdir -p scripts
    for file in "$new"/*.yml "$new"/LICENSE; do mv -f "$file" .; done
    for file in "$new"/scripts/*.sh; do mv -f "$file" scripts/; done
    echo "$1" > "$new/VERSION"
    mv -f "$new/VERSION" VERSION
    REPLACED=yes
  fi
  rm -rf "$new" "$new.tar"
}

# The image this installation runs, ready to start: downloaded or built.
# $1: the service that builds it.
prepare_image() {
  local version last
  # What the dashboard asks to update with (scripts/updates.sh): made here, or
  # Docker makes it, as root.
  mkdir -p "$(updates_folder)/inbox" 2>/dev/null || true
  version="$(image_version)"
  if [ -z "$version" ]; then
    if [ ! -f Dockerfile ]; then
      echo "ronin: falta RONIN_VERSION en $ENV_FILE, la versión que se descarga. Están en $RONIN_RELEASES" >&2
      return 1
    fi
    compose build "$1"
    return
  fi
  download_version "$version" || return 1
  sync_files "$version" || return 1
  # It starts over with the new scripts, which say it.
  [ -z "$REPLACED" ] || return 0
  last="$(latest_version 5)" || return 0
  [ "$last" = "$version" ] || echo "ronin: corre la versión $version. La última publicada es $last."
}

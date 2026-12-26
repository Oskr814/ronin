#!/usr/bin/env bash
# Installs ronin without a copy of its repository (#1381): downloads the
# image of a published version and takes out of it, into a folder, what the
# installation is run with (its compose files and its scripts).
#   curl -fsSL https://github.com/Oskr814/ronin/releases/latest/download/install.sh | bash
#   … | bash -s -- [--version v2026.12.24-1] [carpeta]
# Without a version, the last one; without a folder, ./ronin. It doesn't
# start anything: it says what's next. Read from a pipe, so everything is in
# a function: a download cut halfway runs nothing. Each release carries it,
# signed (.github/workflows/publish.yml). It never asks for sudo, a password
# or a token.
set -euo pipefail

main() {
  local registry=ghcr.io/oskr814/ronin releases=https://github.com/Oskr814/ronin/releases
  local version="" dir="" url partial
  while [ $# -gt 0 ]; do
    case "$1" in
      --version) version="${2:-}"; [ -n "$version" ] || usage; shift ;;
      -*) usage ;;
      *) [ -z "$dir" ] || usage; dir="$1" ;;
    esac
    shift
  done
  dir="${dir:-ronin}"

  command -v docker >/dev/null 2>&1 || fail "falta Docker: https://docs.docker.com/get-docker/"
  docker compose version >/dev/null 2>&1 || fail "falta Docker Compose v2 (docker compose)."
  docker info >/dev/null 2>&1 || fail "Docker no responde. Puede estar apagado, o tu usuario no tiene permiso para usarlo."
  if [ -e "$dir" ] && { [ ! -d "$dir" ] || [ -n "$(ls -A "$dir")" ]; }; then
    fail "$dir ya existe y no está vacía. Para actualizar una instalación: scripts/local.sh update, o scripts/deploy.sh --version latest en un servidor."
  fi

  if [ -z "$version" ]; then
    url="$(curl -fsSL --max-time 20 -o /dev/null -w '%{url_effective}' "$releases/latest")" || fail "no se pudo ver cuál es la última versión en $releases."
    version="${url##*/}"
  fi
  [[ "$version" =~ ^v[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9]+$ ]] || fail "«$version» no es una versión: van como v2026.12.24-1. Están en $releases"

  if ! docker image inspect "$registry:$version" >/dev/null 2>&1; then
    echo "ronin: descargando la versión $version"
    docker pull "$registry:$version" || fail "no se pudo descargar la versión $version."
    check_origin "$registry" "$version" || exit 1
  fi

  # Whole or not at all: next to its place, and moved there at the end.
  mkdir -p "$(dirname "$dir")"
  partial="$(mktemp -d "$(dirname "$dir")/.ronin.XXXXXX")"
  # shellcheck disable=SC2064
  trap "rm -rf '$partial'" EXIT
  docker run --rm --network none --entrypoint tar "$registry:$version" -C /app/install -cf - . 2>/dev/null | tar -xf - -C "$partial" 2>/dev/null \
    || fail "la versión $version no se puede instalar así. Hace falta una más nueva que v2026.12.24-1."
  echo "$version" > "$partial/VERSION"
  chmod 755 "$partial"
  [ ! -d "$dir" ] || rmdir "$dir"
  mv "$partial" "$dir"

  cat <<EOF

ronin $version quedó en $dir. Sigue uno de estos pasos:

  Para ti, en esta máquina:   $dir/scripts/local.sh
  Para un equipo, en un servidor:   $dir/scripts/init.sh

La guía: https://oskr814.github.io/ronin/operar/modo-personal/ o https://oskr814.github.io/ronin/operar/docker/
EOF
}

# As in scripts/image.sh, which isn't here yet.
check_origin() {
  local digest
  if ! gh attestation --help >/dev/null 2>&1 || ! gh auth status --hostname github.com >/dev/null 2>&1; then
    echo "ronin: la firma de la imagen queda sin comprobar: hace falta gh, en una versión reciente y con la sesión iniciada."
    return 0
  fi
  digest="$(grep -m1 "^$1@" < <(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$1:$2" 2>/dev/null) || true)"
  if [ -n "$digest" ] && gh attestation verify "oci://$digest" --repo Oskr814/ronin \
    --cert-identity-regex "^https://github\.com/(?i:oskr814)/ronin/\.github/workflows/publish\.yml@refs/tags/${2//./\\.}\$" \
    --source-ref "refs/tags/$2" >/dev/null; then
    echo "ronin: la imagen es la que publicó Oskr814/ronin como $2"
    return 0
  fi
  docker image rm "$1:$2" >/dev/null 2>&1 || true
  echo "ronin: no se pudo comprobar que la imagen sea la versión $2 publicada por Oskr814/ronin. Se descartó." >&2
  return 1
}

fail() { echo "ronin: $1" >&2; exit 1; }
usage() { echo "Uso: install.sh [--version <versión>] [carpeta]" >&2; exit 2; }

main "$@"

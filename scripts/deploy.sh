#!/usr/bin/env bash
# Deploys ronin (#325): the version in .env (RONIN_VERSION), downloaded, or
# without one, what's checked out, built (#1381). The API first, then the
# runner, each on its own. `docker compose up -d` for both at once creates
# every container before starting any, so the new API would wait, down, for
# the old runner's drain. Run it on main:
#   git pull && scripts/deploy.sh          the API and then the runner
#   scripts/deploy.sh api                  only the API (the dashboard, the portal, the webhooks)
#   scripts/deploy.sh runner               only the runner (the jobs and the agents)
#   scripts/deploy.sh --version latest     goes to the last version published, or to the one it says
#   scripts/deploy.sh --build              goes back to building what's checked out
# The API is compose's `ronin` service.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

ENV_FILE=.env
compose() { docker compose "$@"; }
# shellcheck source=scripts/image.sh
. scripts/image.sh
# shellcheck source=scripts/env-check.sh
. scripts/env-check.sh

usage() { echo "uso: scripts/deploy.sh [api|runner] [--version <versión>|latest | --build]" >&2; exit 2; }

what=all
image=""
while [ $# -gt 0 ]; do
  case "$1" in
    all | api | runner) what="$1" ;;
    --version) image="${2:-}"; [ -n "$image" ] || usage; shift ;;
    --build) image=--build ;;
    *) usage ;;
  esac
  shift
done

if [ "$image" = --build ]; then
  use_build
elif [ -n "$image" ]; then
  use_version "$image"
fi

# A pinned image (RONIN_IMAGE_TAG=live-…; Operar → Docker, «Volver a una versión») is
# the one to go back to: building would put this checkout's code over it.
tag="${RONIN_IMAGE_TAG:-$(grep -s '^RONIN_IMAGE_TAG=' .env | cut -d= -f2- || true)}"
if [ -z "$(image_version)" ] && [[ "$tag" == live-* ]]; then
  echo "deploy: la imagen está fijada en ronin:$tag, la de volver atrás; no se construye encima." >&2
  echo "deploy: para desplegar otra versión, pon en .env un RONIN_IMAGE_TAG nuevo (por ejemplo, el commit) y vuelve a correrlo." >&2
  exit 1
fi

prepare_image ronin
# The version came with its own scripts: the rest is up to them.
[ -z "$REPLACED" ] || exec bash scripts/deploy.sh "$what"
# Before touching what runs (#1390). Going back to the version there was
# (scripts/updates.sh) doesn't ask: it ran with this same .env.
[ -n "${RONIN_SKIP_ENV_CHECK:-}" ] || env_ready
if [ "$what" != runner ]; then
  docker compose up -d --no-deps ronin
  echo "deploy: la API está arriba"
fi
if [ "$what" != api ]; then
  # Waits while the old runner drains: what it started ends first.
  echo "deploy: el runner espera a que termine lo que está corriendo (docker compose logs -f runner)"
  docker compose up -d --no-deps runner
  echo "deploy: el runner está arriba"
fi

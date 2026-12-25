#!/usr/bin/env bash
# `ronin init` with Docker (#235, stage 5): downloads the image, writes .env and
# repos.json asking for what's missing (src/apps/cli/init.ts) and brings the
# database up to date. Then `docker compose up -d`. Safe to re-run: only
# what's missing is asked. Its flags go to init, e.g.
#   scripts/init.sh --repo owner/nombre --set RUNNER_ID=persona
# A new installation starts on the last version published (#1381), which goes
# in .env as RONIN_VERSION; one made with scripts/install.sh, on its own. With --build, or on an installation that already
# builds its own, the image comes from this checkout.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

ENV_FILE=.env
compose() { docker compose "$@"; }
# shellcheck source=scripts/image.sh
. scripts/image.sh

build=false
args=()
for arg in "$@"; do
  if [ "$arg" = --build ]; then build=true; else args+=("$arg"); fi
done

if [ ! -f .env ]; then
  touch .env
  chmod 600 .env
fi

if [ "$build" = true ]; then
  use_build
elif [ -z "$(env_value RONIN_PG_PASSWORD)$(image_version)${RONIN_IMAGE_TAG:-$(env_value RONIN_IMAGE_TAG)}" ]; then
  use_version "$(first_version)" new
fi
prepare_image ronin
docker compose run --rm init --steps env,repos ${args[@]+"${args[@]}"}
docker compose up -d --wait postgres
docker compose run --rm init --steps migrate

cat <<'EOF'

Listo. Para levantar ronin:
  docker compose up -d
Después, un login de Claude por cuenta (la de por defecto, /claude/default):
  docker compose exec ronin claude
La guía: https://oskr814.github.io/ronin/operar/docker/
EOF

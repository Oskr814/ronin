#!/usr/bin/env bash
# One-time setup step (idempotent, safe to re-run): creates every ronin:*
# label used by the pipeline in every repo ronin works on (its database), including
# this runner's own assignment label (ronin:runner-<RUNNER_ID>). Run
# manually, using your own `gh auth` session — this is a human setup step,
# not something the supervisor does on its own. Without this, a fresh
# RUNNER_ID has no label to pick from the GitHub UI when you go to assign
# yourself a spec PR.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# What the environment already says wins over .env: in Docker, compose.yml
# sets DATABASE_URL.
PRESET_DATABASE_URL="${DATABASE_URL:-}"
set -a
source "$REPO_DIR/.env"
set +a

: "${RUNNER_ID:?RUNNER_ID no está seteado en .env}"
DATABASE_URL="${PRESET_DATABASE_URL:-${DATABASE_URL:-}}"
# shellcheck source=scripts/repos-list.sh
source "$REPO_DIR/scripts/repos-list.sh"
REPOS="$(ronin_repos "$REPO_DIR")"
if [[ -z "$REPOS" ]]; then
  echo "ronin todavía no tiene repositorios: se suman en el tablero, en Ajustes → Workspaces." >&2
  exit 1
fi

LABELS=(
  "ronin|Gestionado por el supervisor ronin"
  "ronin:ready|Spec listo para que un runner lo tome"
  "ronin:in-progress|En curso"
  "ronin:blocked|Esperando una decisión humana"
  "ronin:done|Completado"
  "ronin:auto-merge|Mergear apenas esté aprobado y en verde (ver docs/DESIGN.md §13)"
  "ronin:runner-$RUNNER_ID|Asignado a este runner (ver docs/DESIGN.md §1 y §9)"
)

for repo in $REPOS; do
  echo "Creando labels en $repo..."
  for entry in "${LABELS[@]}"; do
    name="${entry%%|*}"
    desc="${entry#*|}"
    gh label create "$name" --repo "$repo" --force --color ededed --description "$desc"
    echo "  ✓ $name"
  done
done

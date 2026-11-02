#!/usr/bin/env bash
# Formats with Prettier the code this branch changes against its base, and
# what isn't committed yet: each PR formats the files it touches, and the
# rest of the repo gets formatted in one PR of its own later (#505).
#   pnpm format            formats them in place
#   pnpm format --check    only says which aren't formatted (the CI)
# The base is origin/roadmap; BASE=origin/main for a fix against main.
set -euo pipefail
cd "$(dirname "$0")/.."
base="${BASE:-origin/roadmap}"
mode=--write
[ "${1:-}" = --check ] && mode=--check

files=$( {
  git diff --name-only --diff-filter=ACMR "$(git merge-base "$base" HEAD)"
  git ls-files --others --exclude-standard
} | grep -E '\.(ts|tsx|js|mjs|cjs|css)$' | sort -u || true)
[ -n "$files" ] || { echo "nada que formatear"; exit 0; }

# shellcheck disable=SC2086
exec prettier "$mode" --ignore-path .prettierignore $files

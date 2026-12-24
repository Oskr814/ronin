#!/usr/bin/env bash
# Formats the whole repo with Prettier, except what .prettierignore leaves out.
#   pnpm format            formats it in place
#   pnpm format --check    only says which files aren't formatted (the CI)
set -euo pipefail
cd "$(dirname "$0")/.."
mode=--write
[ "${1:-}" = --check ] && mode=--check

exec prettier "$mode" --log-level warn .

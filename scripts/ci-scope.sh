#!/usr/bin/env bash
# What the CI has to run for a change (.github/workflows/ci.yml): reads the
# changed files, one per line, and prints, for $GITHUB_OUTPUT,
#   format    true, unless it's all Markdown, which Prettier leaves alone
#   code      true when something outside the documentation changed
#   backend   all | related | none
#   frontend  all | related | none
# `related`: that side didn't change, but it may import something that did.
# Only the tests that reach a changed file run (vitest --changed).
# A file it doesn't know counts as the backend's: when in doubt, it runs.
set -euo pipefail

format=false code=false backend=false frontend=false
while IFS= read -r file || [ -n "$file" ]; do
  case "$file" in *.md) ;; *) format=true ;; esac

  case "$file" in
    # What both sides are tested, checked or built with.
    package.json | pnpm-lock.yaml | tsconfig*.json | vitest.config.ts | eslint.config.js | .prettier* | \
      .github/workflows/ci.yml | scripts/ci-scope.sh | scripts/test.sh | test/global-*.ts | test/setup-env.ts)
      backend=true frontend=true ;;
    src/apps/dashboard/* | src/apps/portal/* | src/apps/live/* | src/ui/* | scripts/perf*) frontend=true ;;
    docs/* | .github/* | LICENSE) ;;
    # At the root only: the ones in prompts/, plugin/ and templates/ are the
    # agents', and there are tests about them.
    */*) backend=true ;;
    *.md) ;;
    *) backend=true ;;
  esac
done

if $backend || $frontend; then code=true; fi

side() { if "$1"; then echo all; elif $code; then echo related; else echo none; fi; }

echo "format=$format"
echo "code=$code"
echo "backend=$(side "$backend")"
echo "frontend=$(side "$frontend")"

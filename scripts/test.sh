#!/usr/bin/env bash
# pnpm test: the tests, with the Postgres they need (#831). Without
# TEST_DATABASE_URL, starts the throwaway one of compose.test.yml (project
# ronin-test, never the installation's) and points the tests at it.
# Arguments go to vitest: `pnpm test src/platform/state`.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -z "${TEST_DATABASE_URL:-}" ]; then
  port="${TEST_PG_PORT:-54329}"
  docker compose -f compose.test.yml up -d --wait >/dev/null
  export TEST_DATABASE_URL="postgres://ronin:ronin@127.0.0.1:${port}/ronin_test"
fi

exec npx vitest run "$@"

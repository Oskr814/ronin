#!/usr/bin/env bash
# After each job (ACTIONS_RUNNER_HOOK_JOB_COMPLETED), even a cancelled one:
# its turn goes back to ronin (src/domains/ci/turns.ts).
TURNS=${CI_TURNS_DIR:-/ci-turns}
id=$(cat "/tmp/ronin-turn-${RUNNER_NAME:-runner}" 2>/dev/null) || exit 0
touch "$TURNS/$id.done"

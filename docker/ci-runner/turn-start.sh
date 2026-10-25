#!/usr/bin/env bash
# Before each job (ACTIONS_RUNNER_HOOK_JOB_STARTED): asks ronin for a turn
# among the repo's tasks (#474) and waits for it. ronin's runner watches the
# folder (src/domains/ci/turns.ts): it marks the request .seen, waits for a
# slot of the repo at the lowest priority, and writes .go. If ronin doesn't
# answer, or the wait gets too long for the job's own timeout, the job goes
# ahead without a turn rather than fail.
set -uo pipefail

TURNS=${CI_TURNS_DIR:-/ci-turns}
# One id per job, kept for turn-end.sh: two jobs in a row never share files.
id="${RUNNER_NAME:-runner}-$(date +%s)-$RANDOM"
echo "$id" > "/tmp/ronin-turn-${RUNNER_NAME:-runner}"
max=$(( ${CI_TURN_MAX_WAIT_MIN:-300} * 60 ))

printf '{"repo":"%s","run":"%s","job":"%s","at":"%s"}\n' "${GITHUB_REPOSITORY:-}" "${GITHUB_RUN_ID:-}" "${GITHUB_JOB:-}" "$(date -u +%FT%TZ)" > "$TURNS/$id.want"
echo "ronin: esperando turno para este job entre las tareas de ${GITHUB_REPOSITORY:-}…"

waited=0
while [ ! -f "$TURNS/$id.go" ]; do
  if [ ! -f "$TURNS/$id.seen" ] && [ "$waited" -ge 120 ]; then
    echo "ronin: no respondió en 2 minutos; el job sigue sin turno."
    exit 0
  fi
  if [ "$waited" -ge "$max" ]; then
    echo "ronin: el job esperó $(( max / 60 )) minutos; sigue sin turno para no vencer."
    exit 0
  fi
  [ $(( waited % 60 )) -eq 0 ] && [ "$waited" -gt 0 ] && echo "ronin: sigue esperando turno ($(( waited / 60 )) min)…"
  sleep 5
  waited=$(( waited + 5 ))
done
echo "ronin: turno concedido después de $(( waited / 60 )) min."

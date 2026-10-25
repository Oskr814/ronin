#!/usr/bin/env bash
# The CI runner of a product repo (#474): GitHub's own runner image, with
# ronin's hooks. It takes the jobs whose `runs-on` asks for its label, which
# a repo only does while ronin hosts its CI (vars.CI_RUNNER, set when the
# repo's Actions minutes run out). Each job asks ronin for a turn first
# (turn-start.sh), so it counts as one of the repo's tasks.
#
#   docker compose run --rm ci-runner register <owner/repo> <token> [label]
#       registers it, once, with the token of Settings → Actions → Runners →
#       New self-hosted runner (an admin's; it lasts an hour).
#   docker compose --profile ci up -d ci-docker ci-runner
#       runs every registered one.
#
# Nothing of ronin's is here: no database, no token. Only the turns' folder.
set -euo pipefail

STATE=/state
TURNS=${CI_TURNS_DIR:-/ci-turns}

dir_of() { echo "$STATE/${1//\//__}"; }

# As root only to hand the volumes to the runner's user: GitHub's runner
# refuses to run as root, and the jobs run as that user, as on GitHub's.
as_runner() { runuser -u runner -- "$@"; }
mkdir -p "$STATE" /work "$TURNS"
chown runner:runner "$STATE" /work
# ronin (root) writes .seen and .go there, the hooks (runner) .want and .done.
chmod 0777 "$TURNS"

# What ronin reads to know which repos it can host the CI of, and with which label.
publish() {
  local out="[" sep=""
  for d in "$STATE"/*/; do
    [ -f "$d/runner/.runner" ] || continue
    out+="$sep{\"repo\":\"$(cat "$d/repo")\",\"label\":\"$(cat "$d/label")\"}"
    sep=","
  done
  echo "$out]" > "$TURNS/runners.json.tmp" && mv "$TURNS/runners.json.tmp" "$TURNS/runners.json"
}

case "${1:-run}" in
  register)
    repo=${2:?falta el repo (owner/repo)}
    token=${3:?falta el token de registro}
    label=${4:-ronin}
    dir=$(dir_of "$repo")
    rm -rf "$dir"
    as_runner mkdir -p "$dir"
    as_runner cp -a /home/runner/. "$dir/runner/"
    echo "$repo" | as_runner tee "$dir/repo" > /dev/null
    echo "$label" | as_runner tee "$dir/label" > /dev/null
    cd "$dir/runner"
    # Only its own label: a workflow asking for `self-hosted` never lands here.
    as_runner ./config.sh --unattended --url "https://github.com/$repo" --token "$token" \
      --name "ronin-${repo//\//-}" --labels "$label" --no-default-labels --work /work --replace
    publish
    echo "Registrado para $repo con la etiqueta $label."
    ;;
  run)
    mkdir -p "$TURNS"
    publish
    pids=()
    for d in "$STATE"/*/; do
      [ -f "$d/runner/.runner" ] || continue
      (cd "$d/runner" && exec runuser -u runner -- ./run.sh) &
      pids+=($!)
    done
    if [ ${#pids[@]} -eq 0 ]; then
      echo "No hay ningún runner registrado: docker compose run --rm ci-runner register <owner/repo> <token>"
      exec sleep infinity
    fi
    # One that ends takes the container with it, and restart brings them all back.
    wait -n
    exit 1
    ;;
  *)
    echo "Uso: register <owner/repo> <token> [label] | run" >&2
    exit 2
    ;;
esac

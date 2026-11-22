#!/usr/bin/env bash
# The ronin image's entrypoint (#235, stage 5).
#   server (the default)  gets the container ready and starts ronin, all in one process
#   api                   the same, but only the listeners: the jobs go to the runner (#325)
#   runner                the scheduler and the job queue's runner, without listeners
#   init [flags]          `ronin init` (src/apps/cli/init.ts)
#   migrate               brings DATABASE_URL's database up to date
#   anything else         runs as is (bash, claude, gh…)
set -euo pipefail
cd /app

DATA_DIR="${RONIN_DATA_DIR:-/data}"

# git and gh act as ronin's GitHub account, with its token: gh reads GH_TOKEN,
# and git asks gh for the credentials of github.com. The identity of its
# commits is that account's, as on a runner installed by hand.
setup_git() {
  export GH_TOKEN="${GH_TOKEN:-${RONIN_GITHUB_TOKEN:-}}"
  # Personal mode (#503): the token is the dev's, and so is the login.
  if [ "${RONIN_MODE:-}" = personal ] && [ -z "${RONIN_GITHUB_LOGIN:-}" ]; then
    RONIN_GITHUB_LOGIN="$(gh api user -q .login 2>/dev/null || true)"
  fi
  git config --global credential.https://github.com.helper '!gh auth git-credential'
  # The volumes' checkouts were made by other containers; git refuses to
  # work in a repo owned by someone else unless told to.
  git config --global --replace-all safe.directory '*'
  if [ -n "${RONIN_GITHUB_LOGIN:-}" ]; then
    git config --global user.name >/dev/null || git config --global user.name "$RONIN_GITHUB_LOGIN"
    git config --global user.email >/dev/null || git config --global user.email "$RONIN_GITHUB_LOGIN@users.noreply.github.com"
  fi
}

# Personal mode (#503): the repos scripts/local.sh was told
# (RONIN_PERSONAL_REPOS, comma-separated owner/name), added to repos.json if
# they aren't there yet. What's there stays. With the database, the API
# imports that file when it starts: only the repos the base doesn't have go
# in (#662).
personal_repos() {
  [ "${RONIN_MODE:-}" = personal ] && [ -n "${RONIN_PERSONAL_REPOS:-}" ] || return 0
  local args=()
  IFS=',' read -ra wanted <<< "$RONIN_PERSONAL_REPOS"
  for repo in "${wanted[@]}"; do
    repo="$(echo "$repo" | tr -d '[:space:]')"
    [ -n "$repo" ] && args+=(--repo "$repo")
  done
  [ ${#args[@]} -gt 0 ] || return 0
  node dist/apps/cli/init.js --steps repos --yes --repos-file "${REPOS_CONFIG_PATH:-$DATA_DIR/repos.json}" --repos-dir "${RONIN_REPOS_DIR:-/repos}" "${args[@]}"
}

# Every repo cloned where its entry says, if it isn't there yet: the repos
# volume isn't backed up, so a recovered installation clones them again on
# its first start. With the database the repos live there (#662), and a
# repos.json is only what the API imports when it starts.
clone_missing() {
  local repos="${REPOS_CONFIG_PATH:-$DATA_DIR/repos.json}"
  if [ -z "${DATABASE_URL:-}" ] && [ ! -f "$repos" ]; then
    echo "ronin: no hay $repos todavía (ronin init lo crea)"
    return 0
  fi
  node dist/apps/cli/repo-paths.js "$repos" | while IFS=$'\t' read -r repo path; do
    [ -e "$path/.git" ] && continue
    echo "ronin: clonando $repo en $path"
    mkdir -p "$(dirname "$path")"
    git clone --quiet "https://github.com/$repo.git" "$path" || echo "ronin: no se pudo clonar $repo" >&2
  done
}

# The dashboard listens on 127.0.0.1 (apps/api/main.ts). This container
# shares its network with the Tailscale sidecar, so `tailscale serve`, through
# the sidecar's socket, publishes it on the tailnet as
# scripts/setup-server-service.sh does on a runner installed by hand. In the
# background: the sidecar may still be starting.
publish_dashboard() {
  [ -n "${DASHBOARD_SESSION_SECRET:-}" ] || return 0
  local https="${DASHBOARD_TAILNET_HTTPS_PORT:-8443}" local_port="${SERVER_TAILNET_PORT:-3940}"
  for _ in $(seq 1 60); do
    if tailscale serve --bg --https="$https" "http://127.0.0.1:$local_port" >/dev/null 2>&1; then
      echo "ronin: tablero publicado en la tailnet, puerto $https"
      return 0
    fi
    sleep 2
  done
  echo "ronin: no se pudo publicar el tablero con tailscale serve (¿está el sidecar de Tailscale?)" >&2
}

# What the agent's user (#257, src/platform/agents/agent-user.ts) must not
# reach: ronin's data, the Claude accounts (a run as an agent gets a config
# of its own and the account's token, src/platform/claude/run-config.ts; an
# account lent to an agent before goes back to root), the Docker daemon's
# client certificates (Docker is root on the host) and the Tailscale sockets,
# the dashboard's node and the previews' (they publish on the tailnet). ronin,
# as root, is not bound by any of it.
lock_down() {
  chmod o-rwx "$DATA_DIR"
  [ -d /claude ] && chown -R root:root /claude && chmod 700 /claude
  [ -d /certs ] && chmod 700 /certs
  [ -d /var/run/tailscale ] && chmod 700 /var/run/tailscale
  [ -d /var/run/tailscale-previews ] && chmod 700 /var/run/tailscale-previews
  return 0
}

case "${1:-server}" in
  server)
    # Personal mode (#503): the token is the dev's gh, which scripts/local.sh
    # hands it on every start (#501); without it there's nothing to work as.
    if [ "${RONIN_MODE:-}" = personal ] && [ -z "${RONIN_GITHUB_TOKEN:-}" ]; then
      echo "ronin: falta el token de tu gh. En modo personal se levanta con scripts/local.sh, que se lo pasa." >&2
      exit 1
    fi
    mkdir -p "$DATA_DIR/logs" "$DATA_DIR/.ronin-slots" "${CLAUDE_CONFIG_DIR:-/claude/default}"
    setup_git
    lock_down
    personal_repos
    clone_missing
    publish_dashboard &
    exec node dist/apps/api/main.js
    ;;
  # The repos are cloned by the runner, the one that works on them: two
  # containers cloning the same one at once would step on each other.
  api)
    mkdir -p "$DATA_DIR/logs" "$DATA_DIR/.ronin-slots" "${CLAUDE_CONFIG_DIR:-/claude/default}"
    setup_git
    lock_down
    publish_dashboard &
    RONIN_ROLE=api exec node dist/apps/api/main.js
    ;;
  runner)
    mkdir -p "$DATA_DIR/logs" "$DATA_DIR/.ronin-slots" "${CLAUDE_CONFIG_DIR:-/claude/default}"
    setup_git
    lock_down
    clone_missing
    export RONIN_ROLE=runner
    exec node dist/apps/api/jobs/main.js
    ;;
  init)
    shift
    exec node dist/apps/cli/init.js "$@"
    ;;
  migrate)
    exec node dist/apps/cli/init.js --steps migrate
    ;;
  *)
    setup_git
    exec "$@"
    ;;
esac

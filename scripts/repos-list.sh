# Sourced by scripts/init-labels.sh and scripts/init-webhooks.sh: the repos
# ronin works on, one owner/name per line, from its database (#662), where
# Ajustes → Workspaces adds them. In Docker, from the image's build (/app);
# without it, from this checkout's.
ronin_repos() {
  local repo_dir="$1"
  : "${DATABASE_URL:?DATABASE_URL no está seteado: los repositorios están en la base de ronin}"
  if [[ -f /app/dist/apps/cli/repo-paths.js ]]; then
    node /app/dist/apps/cli/repo-paths.js
  elif [[ -f "$repo_dir/dist/apps/cli/repo-paths.js" ]]; then
    node "$repo_dir/dist/apps/cli/repo-paths.js"
  else
    (cd "$repo_dir" && pnpm exec tsx src/apps/cli/repo-paths.ts)
  fi | cut -f1
}

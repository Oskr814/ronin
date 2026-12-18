import { useSnapshot } from '@apps/dashboard/src/shell/hooks.js';

// Métricas is of the workspace the dashboard is in (#708): each tab asks
// the server for that one, which checks it against what the session sees.
// Without a workspace there's nothing to measure.
export function useMetricsWorkspace(): { slug: string; name: string; repos: string[] } | null {
  const scope = useSnapshot().workspaces;

  return scope?.list.find((w) => w.slug === scope.current) ?? null;
}

// A repo chosen in another workspace isn't this one's: all of them, then.
export const repoIn = (repo: string, workspace: { repos: string[] } | null): string => (workspace?.repos.includes(repo) ? repo : '');

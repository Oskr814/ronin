import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { safeRepo } from '@apps/dashboard/src/shell/state.js';
import { githubWebUrl, isGithubUrl } from '@apps/dashboard/src/lib/github-web.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';

// What an item's page says of its slices and checks, and the links it opens.

export const sliceState = (w: Words): Record<string, [string, string]> => ({
  merged: ['ok', 'mergeada'],
  open: ['warn', 'abierta'],
  pending: ['pending', 'pendiente'],
  closed: ['crit', `${w.change.one} cerrado sin mergear`],
});
// A pending check is GitHub's, not ronin's work: it doesn't spin (#519).
export const CHECK_STATE: Record<string, [string, string]> = { passed: ['ok', 'pasó'], pending: ['run', 'corriendo'], failed: ['crit', 'falló'] };

export const prUrl = (repo: string, number: number) => (safeRepo(repo) ? githubWebUrl(`${repo}/pull/${number}`) : null);
// The item on GitHub, null for another tracker's work.
export function githubUrl(item: SnapshotItem): string | null {
  if (item.url && isGithubUrl(item.url)) return item.url;
  if (item.number === undefined || !safeRepo(item.repo)) return null;

  return githubWebUrl(`${item.repo}/${item.kind === 'pr' ? 'pull' : 'issues'}/${item.number}`);
}

import { dayMonth } from '@apps/dashboard/src/lib/format.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { type Item, safeRepo } from '../state.js';
import { githubWebUrl, isGithubUrl } from '@apps/dashboard/src/lib/github-web.js';

// What the context column says of slices and checks, and the links it opens.

export const sliceState = (w: Words): Record<string, [string, string]> => ({
  merged: ['ok', 'mergeada'],
  open: ['warn', 'abierta'],
  pending: ['pending', 'pendiente'],
  closed: ['crit', `${w.change.one} cerrado sin mergear`],
});
// A pending check is GitHub's, not ronin's work: it doesn't spin (#519).
export const CHECK_STATE: Record<string, [string, string]> = { passed: ['ok', 'pasó'], pending: ['run', 'corriendo'], failed: ['crit', 'falló'] };
// A cycle ends at midnight: its last day is the one before.
export const endDay = (iso: string) => dayMonth(new Date(Date.parse(iso) - 1).toISOString());
export const safeLinear = (url: unknown): url is string => typeof url === 'string' && url.startsWith('https://linear.app/');
export const prUrl = (repo: string, number: number) => (safeRepo(repo) ? githubWebUrl(`${repo}/pull/${number}`) : null);
export function githubUrl(item: Item & { url?: string }) {
  if (item.url && isGithubUrl(item.url)) return item.url;
  if (item.number === undefined || !safeRepo(item.repo)) return null;
  return githubWebUrl(`${item.repo}/${item.kind === 'pr' ? 'pull' : 'issues'}/${item.number}`);
}

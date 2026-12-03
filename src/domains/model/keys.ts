// What the import and the model's writes share without loading the rest of
// the import (#501): the key of a GitHub issue or PR in external_refs, and
// the reasons of the blocks the import opens and resolves: ronin:blocked,
// with the reason repo_state kept (detail), and a work no person is
// responsible for (§5).
import type { WorkTarget } from './types.js';

export const refKey = (repo: string, number: number) => `${repo}#${number}`;

// A GitHub issue's or PR's key (owner/repo#n).
export const GITHUB_KEY = /^([^/\s#]+\/[^/\s#]+)#(\d+)$/;

// A work's id in the dashboard: its key on GitHub, its workspace's slug
// before it on another tracker.
export function workItemId(key: string, workspace: string): string {
  return GITHUB_KEY.test(key) ? key : `${workspace}/${key}`;
}

// How external_refs finds it: the connection, when the target says it, and
// the issue's id there.
export function refOfTarget(repo: string, target: WorkTarget): { connectionId: string | null; externalId: string } {
  return typeof target === 'number' ? { connectionId: null, externalId: refKey(repo, target) } : { connectionId: target.connectionId, externalId: target.id };
}

export const BLOCK_LABELED = 'labeled';
export const BLOCK_MISSING_RESPONSIBLE = 'missing_responsible';
export const IMPORT_BLOCK_REASONS = [BLOCK_LABELED, BLOCK_MISSING_RESPONSIBLE];

// The core's, which the import leaves alone: GitHub never shows it.
export const BLOCK_QUOTA = 'quota_exhausted';

// The blocks the tracker shows (§8 step 3, reflect.ts): today, the one of
// ronin:blocked.
export const REFLECTED_BLOCK_REASONS = [BLOCK_LABELED];

// The issue was closed outside while a PR of its is still open: it waits
// for that PR, as today, and then finishes (§8 step 3, ingest.ts). The
// tracker doesn't show it: it's already closed there.
export const BLOCK_CLOSED_OUTSIDE = 'closed_outside';

// The open blocks that don't stop the planner from taking a work: the
// quota's (it waits for it on its own) and the import's work without a
// responsible (nobody acts on it until works are assigned from ronin, S4).
export const NON_STOPPING_BLOCK_REASONS = [BLOCK_QUOTA, BLOCK_MISSING_RESPONSIBLE];

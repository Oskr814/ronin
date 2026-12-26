import type { Db } from '@platform/db/db.js';
import { listDeploys } from './store.js';
import type { DeployRecord } from './types.js';

// What of the deploys may still change on GitHub (#1476): what following
// them (follow.ts), finding the releases made outside ronin (deploy.ts) and
// the periodic queries (apps/api/jobs/watch/deploys.ts) agree on.

// GitHub's limit to re-run a workflow run.
export const RERUN_WINDOW_MS = 30 * 24 * 60 * 60_000;

// How far back releases made outside ronin are looked for (#462): enough
// for a runner that was down a while, not so much that it tells people
// about a release that's been live for days.
export const FOUND_WITHIN_MS = 24 * 60 * 60_000;

// A failed one is still followed while GitHub lets its runs be re-run.
export const isFollowed = (d: Pick<DeployRecord, 'state' | 'endedAt' | 'at'>, now: number): boolean =>
  d.state === 'running' || (d.state === 'failed' && now - Date.parse(d.endedAt ?? d.at) < RERUN_WINDOW_MS);

// The releases ronin has no record of, published since the newest one it
// knows. `records`: the repository's, the newest first.
export function unrecorded<T extends { tag: string; publishedAt: Date }>(releases: T[], records: Array<Pick<DeployRecord, 'tag' | 'at'>>, now: number): T[] {
  const known = new Set(records.map((d) => d.tag));
  const newest = records[0] ? Date.parse(records[0].at) : 0;

  return releases.filter((r) => !known.has(r.tag) && r.publishedAt.getTime() > newest && now - r.publishedAt.getTime() < FOUND_WITHIN_MS);
}

export async function hasUnrecorded(repo: string, releases: Array<{ tag: string; publishedAt: Date }>, now = Date.now()): Promise<boolean> {
  return releases.length > 0 && unrecorded(releases, await listDeploys(repo), now).length > 0;
}

export type FollowedDeploy = Pick<DeployRecord, 'repo' | 'tag' | 'sha'> & { state: 'running' | 'failed' };

// Every repository's, without what each one carried: it's asked every few seconds.
export async function followedDeploys(db: Db, now = Date.now()): Promise<FollowedDeploy[]> {
  const rows = await db.selectFrom('deploys').select(['repo', 'tag', 'sha', 'state', 'at', 'ended_at']).where('state', 'in', ['running', 'failed']).execute();

  return rows.flatMap(({ repo, tag, sha, state: kept, at, ended_at }) => {
    const state = kept as FollowedDeploy['state'];
    return isFollowed({ state, at: at.toISOString(), ...(ended_at ? { endedAt: ended_at.toISOString() } : {}) }, now) ? [{ repo, tag, sha, state }] : [];
  });
}

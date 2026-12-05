import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { recordEvent } from '@domains/model/work/events.js';
import { refKey } from './keys.js';

// The releases each pull request went out in (#838, table change_releases):
// `deploys` says here what a release carried and how its deploy went, and
// whoever cares reads it from here (the portal, its requests). Each write
// leaves a `release.state` event, which tells the portal's follow-up there
// is something to read (apps/api/jobs/scheduler.ts).

export type ReleaseState = 'published' | 'deployed' | 'failed';

export interface PrRelease {
  pr: number;
  tag: string;
  prerelease: boolean;
  state: ReleaseState;
  at: string;
  endedAt: string | null;
}

const CTX = { source: 'deploys' };

// A release published, with the PRs it carries. Again for the same tag
// leaves the ones already there as they are.
export async function recordRelease(db: Db, input: { repo: string; tag: string; prerelease: boolean; prs: number[]; at: string }): Promise<void> {
  const prs = [...new Set(input.prs)];
  await db.transaction().execute(async (trx) => {
    if (prs.length) {
      await trx
        .insertInto('change_releases')
        .values(prs.map((pr) => ({ repo: input.repo, pr, tag: input.tag, prerelease: input.prerelease, state: 'published' as const, at: input.at })))
        .onConflict((oc) => oc.columns(['repo', 'pr', 'tag']).doNothing())
        .execute();
    }

    await recordEvent(trx, CTX, { entity: null, kind: 'release.state', payload: { repo: input.repo, tag: input.tag, state: 'published', prs } });
  });
}

// How its deploy ended (or that it runs again: back to published).
export async function settleRelease(db: Db, input: { repo: string; tag: string; state: ReleaseState; endedAt: string | null }): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('change_releases')
      .set({ state: input.state, ended_at: input.endedAt })
      .where('repo', '=', input.repo)
      .where('tag', '=', input.tag)
      .execute();

    await recordEvent(trx, CTX, { entity: null, kind: 'release.state', payload: { repo: input.repo, tag: input.tag, state: input.state } });
  });
}

const view = (r: { pr: number; tag: string; prerelease: boolean; state: string; at: Date | string; ended_at: Date | string | null }): PrRelease => ({
  pr: r.pr,
  tag: r.tag,
  prerelease: r.prerelease,
  state: r.state as ReleaseState,
  at: new Date(r.at).toISOString(),
  endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
});

// The releases these PRs of the repo went out in, oldest first.
export async function releasesOfPrs(db: Db, repo: string, prs: number[]): Promise<PrRelease[]> {
  if (!prs.length) return [];

  const rows = await db
    .selectFrom('change_releases')
    .selectAll()
    .where('repo', '=', repo)
    .where('pr', 'in', [...new Set(prs)])
    .orderBy('at')
    .execute();

  return rows.map(view);
}

// What a release carried.
export async function prsOfRelease(db: Db, repo: string, tag: string): Promise<number[]> {
  const rows = await db.selectFrom('change_releases').select('pr').where('repo', '=', repo).where('tag', '=', tag).orderBy('pr').execute();

  return rows.map((r) => r.pr);
}

// The portal's requests a release carried: the one whose pull request it is
// (`pr`, as the portal keeps it), and the one whose work any of its changes
// is (a big one's slices). By their numbers.
export async function requestsInRelease(db: Db, repo: string, tag: string): Promise<number[]> {
  const prs = await prsOfRelease(db, repo, tag);
  if (!prs.length) return [];

  const byPr = await db
    .selectFrom('requests')
    .innerJoin('projects', 'projects.id', 'requests.project_id')
    .select('requests.legacy_portal_number as number')
    .where('projects.repo', '=', repo)
    .where('requests.legacy_portal_number', 'is not', null)
    .where(sql<number>`(requests.data->>'pr')::int`, 'in', prs)
    .execute();
  const byWork = await db
    .selectFrom('external_refs')
    .innerJoin('changes', 'changes.id', 'external_refs.entity_id')
    .innerJoin('works', 'works.id', 'changes.work_id')
    .innerJoin('requests', 'requests.id', 'works.request_id')
    .select('requests.legacy_portal_number as number')
    .where('external_refs.entity_type', '=', 'change')
    .where('external_refs.kind', '=', 'change')
    .where(
      'external_refs.external_id',
      'in',
      prs.map((pr) => refKey(repo, pr)),
    )
    .where('requests.legacy_portal_number', 'is not', null)
    .execute();

  return [...new Set([...byPr, ...byWork].map((r) => r.number!))].sort((a, b) => a - b);
}

import { getDb, type Db } from '@platform/db/db.js';
import type { PortalRequest } from './types.js';

// How far a request is once the team took it (#1467), as the model has it
// now, for the person who asked: nothing of it is kept on the request.
// Without who does it, the issue nor the pull request: only the step, how
// many parts are done when there are several, and since when.

export interface Advance {
  // merged: approved, and not in the application yet. live: it's there.
  // ended: done, and nothing says when it's there (the repo's deploys aren't
  // followed, or it wasn't a change).
  state: 'working' | 'review' | 'merged' | 'live' | 'ended';
  parts: { done: number; total: number } | null;
  startedAt: string | null;
  reviewedAt: string | null;
}

// A repo with no deploy in this long before it closed isn't followed anymore.
const FOLLOWED_MS = 30 * 24 * 60 * 60_000;

const HELD = ['approved', 'fixing', 'big'];
const DONE = ['done', 'resolved'];

interface Work {
  state: string;
  parts: Advance['parts'];
  startedAt: string | null;
  reviewedAt: string | null;
}

async function worksOf(db: Db, ids: string[]): Promise<Map<string, Work>> {
  if (!ids.length) return new Map();

  const [works, tasks, moves] = await Promise.all([
    db.selectFrom('works').select(['id', 'state']).where('id', 'in', ids).execute(),
    db.selectFrom('tasks').select(['work_id', 'state']).where('work_id', 'in', ids).where('state', '!=', 'discarded').execute(),
    db
      .selectFrom('events')
      .select(['entity_id', 'at', 'payload'])
      .where('entity_type', '=', 'work')
      .where('entity_id', 'in', ids)
      .where('kind', '=', 'work.state')
      .orderBy('at')
      .execute(),
  ]);

  return new Map(
    works.map((work) => {
      const parts = tasks.filter((t) => t.work_id === work.id);
      const at = (to: string) => moves.filter((m) => m.entity_id === work.id && m.payload.to === to).map((m) => new Date(m.at).toISOString());

      return [
        work.id,
        {
          state: work.state,
          parts: parts.length > 1 ? { done: parts.filter((t) => t.state === 'merged').length, total: parts.length } : null,
          startedAt: at('in_progress')[0] ?? null,
          reviewedAt: at('in_review').at(-1) ?? null,
        },
      ];
    }),
  );
}

// Whether what it changed is still to come out: it has a change, and by
// then the deploys of its repo were followed (domains/deploys).
async function awaitsRelease(db: Db, r: PortalRequest): Promise<boolean> {
  const closed = r.events?.filter((e) => e.kind === 'closed').at(-1)?.at;
  if (!closed) return false;

  const change =
    r.pr !== undefined ||
    (r.work !== undefined &&
      (await db.selectFrom('changes').select('id').where('work_id', '=', r.work.id).where('state', '=', 'merged').executeTakeFirst()) !== undefined);
  if (!change) return false;

  const followed = await db
    .selectFrom('change_releases')
    .select('tag')
    .where('repo', '=', r.repo)
    .where('state', '=', 'deployed')
    .where('prerelease', '=', false)
    .where('at', '<', new Date(closed))
    .where('at', '>', new Date(Date.parse(closed) - FOLLOWED_MS))
    .limit(1)
    .executeTakeFirst();

  return followed !== undefined;
}

function heldAt(r: PortalRequest, work: Work | undefined): Advance['state'] | null {
  if (work?.state === 'in_review' || work?.state === 'done') return 'review';
  // A big one nobody took yet is still the team's to define.
  if (r.status === 'big') return work?.state === 'ready' || work?.state === 'in_progress' ? 'working' : null;

  return r.pr !== undefined && !work ? 'review' : 'working';
}

// By their numbers; one the team doesn't have yet isn't there.
export async function advancesOf(requests: PortalRequest[], db: Db = getDb()): Promise<Map<number, Advance>> {
  const taken = requests.filter((r) => HELD.includes(r.status) || DONE.includes(r.status));
  const works = await worksOf(db, [...new Set(taken.flatMap((r) => (r.work ? [r.work.id] : [])))]);
  const found = await Promise.all(
    taken.map(async (r): Promise<[number, Advance] | null> => {
      const work = r.work && works.get(r.work.id);
      const state = HELD.includes(r.status) ? heldAt(r, work) : r.deployed ? 'live' : (await awaitsRelease(db, r)) ? 'merged' : 'ended';
      if (!state) return null;

      return [r.number, { state, parts: work?.parts ?? null, startedAt: work?.startedAt ?? null, reviewedAt: work?.reviewedAt ?? null }];
    }),
  );

  return new Map(found.filter((x) => x !== null));
}

import type { Db } from '@platform/db/db.js';
import type { AskKind, ReadAsk } from './types.js';

// The merged PRs whose asks are still to read, the oldest first.
export async function pendingAsks(db: Db, repo: string): Promise<number[]> {
  const rows = await db
    .selectFrom('work_outcomes')
    .select('pr')
    .where('repo', '=', repo)
    .where('asks_state', '=', 'pending')
    .orderBy('merged_at')
    .orderBy('pr')
    .execute();

  return rows.map((r) => r.pr);
}

export async function saveAsks(db: Db, repo: string, pr: number, asks: ReadAsk[]): Promise<void> {
  await db.transaction().execute(async (tx) => {
    await tx.deleteFrom('review_asks').where('repo', '=', repo).where('pr', '=', pr).execute();
    if (asks.length)
      await tx
        .insertInto('review_asks')
        .values(asks.map((a, i) => ({ repo, pr, n: i + 1, kind: a.kind, title: a.title })))
        .execute();
    await tx.updateTable('work_outcomes').set({ asks_state: 'read' }).where('repo', '=', repo).where('pr', '=', pr).execute();
  });
}

// One that couldn't be read isn't counted, nor tried again.
export async function failAsks(db: Db, repo: string, pr: number): Promise<void> {
  await db.updateTable('work_outcomes').set({ asks_state: 'failed' }).where('repo', '=', repo).where('pr', '=', pr).execute();
}

export interface AsksRead {
  // Whether any was ever read in these repos: before that there's nothing to tell.
  started: boolean;
  // The PRs merged in the period with their asks read.
  prs: number;
  asks: Array<{ repo: string; pr: number; kind: AskKind; title: string }>;
}

export async function readAsks(db: Db, repos: string[], since: Date): Promise<AsksRead> {
  if (!repos.length) return { started: false, prs: 0, asks: [] };

  const [ever, prs, asks] = await Promise.all([
    db.selectFrom('work_outcomes').select('pr').where('repo', 'in', repos).where('asks_state', '=', 'read').limit(1).executeTakeFirst(),
    db
      .selectFrom('work_outcomes')
      .select((eb) => eb.fn.countAll<string>().as('count'))
      .where('repo', 'in', repos)
      .where('asks_state', '=', 'read')
      .where('merged_at', '>=', since)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom('review_asks')
      .innerJoin('work_outcomes', (join) => join.onRef('work_outcomes.repo', '=', 'review_asks.repo').onRef('work_outcomes.pr', '=', 'review_asks.pr'))
      .select(['review_asks.repo', 'review_asks.pr', 'review_asks.kind', 'review_asks.title'])
      .where('review_asks.repo', 'in', repos)
      .where('work_outcomes.asks_state', '=', 'read')
      .where('work_outcomes.merged_at', '>=', since)
      .orderBy('work_outcomes.merged_at', 'desc')
      .orderBy('review_asks.pr')
      .orderBy('review_asks.n')
      .execute(),
  ]);

  return { started: Boolean(ever), prs: Number(prs.count), asks: asks.map((a) => ({ ...a, kind: a.kind as AskKind })) };
}

import type { Db } from '@platform/db/db.js';
import { changesIn, toldChanges, type StoredChange } from './changes-store.js';
import type { ChangesView } from './types.js';

// The changes ronin put apart on `<branch>-vivo` (#1028) when one of its runs
// needed the workshop: still their owner's until brought back, dropped or
// asked again. And those of a PR that closed with some.

// Where ronin put the changes apart, and for what run: the last keep done.
export async function keptWhere(db: Db, repo: string, pr: number): Promise<ChangesView['kept']> {
  const row = await db
    .selectFrom('pr_change_actions')
    .select(['result', 'message'])
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('action', '=', 'keep')
    .where('status', '=', 'done')
    .orderBy('asked_at', 'desc')
    .limit(1)
    .executeTakeFirst();

  return row?.result ? { branch: row.result, why: row.message } : null;
}

// The ones ronin put apart (#1028), oldest first.
export async function keptChanges(db: Db, repo: string, pr: number): Promise<StoredChange[]> {
  return changesIn(db, repo, pr, 'kept');
}

// The kept ones back in the workshop, each with its new commit.
export async function broughtBack(db: Db, repo: string, pr: number, commits: Map<string, string>): Promise<void> {
  for (const [id, sha] of commits) await db.updateTable('pr_changes').set({ status: 'done', commit_sha: sha, error: null }).where('id', '=', id).execute();
  toldChanges(db, repo, pr);
}

// The kept ones gone; or asked again (redo), each as a new change on the
// PR's head `headSha`, which the companion makes as any other.
export async function closeKept(db: Db, repo: string, pr: number, redo: { headSha: string } | null): Promise<void> {
  const kept = await keptChanges(db, repo, pr);
  await db.transaction().execute(async (tx) => {
    await tx.updateTable('pr_changes').set({ status: 'discarded' }).where('repo', '=', repo).where('pr', '=', pr).where('status', '=', 'kept').execute();
    for (const c of redo ? kept : [])
      await tx
        .insertInto('pr_changes')
        .values({
          repo,
          pr,
          head_sha: redo!.headSha,
          path: c.path,
          line_from: c.from,
          line_to: c.to,
          quote: c.quote,
          request: c.request,
          page: c.page,
          pick: c.pick ? JSON.stringify(c.pick) : null,
          status: 'pending',
          asked_by: c.askedBy,
        })
        .execute();
  });
  toldChanges(db, repo, pr);
}

// The PRs with changes not sent or kept apart.
export async function prsWithChanges(db: Db, repo: string): Promise<number[]> {
  const rows = await db.selectFrom('pr_changes').select('pr').distinct().where('repo', '=', repo).where('status', 'in', ['done', 'kept']).execute();

  return rows.map((row) => row.pr);
}

// Those of a PR that closed: nobody sends them now. `note`, where they went.
export async function closeOrphanChanges(db: Db, repo: string, pr: number, note: string): Promise<void> {
  await db
    .updateTable('pr_changes')
    .set({ status: 'discarded', error: note })
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', 'in', ['done', 'kept'])
    .execute();
  toldChanges(db, repo, pr);
}

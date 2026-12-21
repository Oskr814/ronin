import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';

// What ronin decides about a pull request that isn't in the code contract
// (#970, migration 0073): its auto-merge (docs/DESIGN.md §13). Its
// spec_state, of the spec pull requests before #1141, no longer runs. Kept
// here, by repo and number, because not every code integration has labels
// or assignees: on GitHub they're written as its reflection, never read.

// The repo's pull requests with auto-merge on.
export async function autoMergePrs(db: Db, repo: string): Promise<Set<number>> {
  const rows = await db.selectFrom('pr_flags').select('pr').where('repo', '=', repo).where('auto_merge', '=', true).execute();

  return new Set(rows.map((r) => r.pr));
}

export async function autoMergeOf(db: Db, repo: string, pr: number): Promise<boolean> {
  const row = await db.selectFrom('pr_flags').select('auto_merge').where('repo', '=', repo).where('pr', '=', pr).executeTakeFirst();

  return row?.auto_merge === true;
}

// On or off. `by`: who turned it on, null for ronin.
export async function setAutoMergeFlag(db: Db, repo: string, pr: number, on: boolean, by: string | null): Promise<void> {
  await db
    .insertInto('pr_flags')
    .values({ repo, pr, auto_merge: on, auto_merge_by: on ? by : null })
    .onConflict((oc) => oc.columns(['repo', 'pr']).doUpdateSet({ auto_merge: on, auto_merge_by: on ? by : null, updated_at: sql<string>`now()` }))
    .execute();
}

// What the labels said before the model kept it (#970), brought once per
// repo by the tick: never over what the model already decided.
export async function importAutoMerge(db: Db, repo: string, prs: number[]): Promise<void> {
  if (prs.length === 0) return;

  await db
    .insertInto('pr_flags')
    .values(prs.map((pr) => ({ repo, pr, auto_merge: true })))
    .onConflict((oc) => oc.columns(['repo', 'pr']).doNothing())
    .execute();
}

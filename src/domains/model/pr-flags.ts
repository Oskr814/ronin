import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { SpecPrState } from '@platform/db/schema.js';

export type { SpecPrState };

// What ronin decides about a pull request that isn't in the code contract
// (#970, migration 0073): its auto-merge (docs/DESIGN.md §13) and, on a
// spec's, whether it was handed to ronin and how its start went (§1). Kept
// here, by repo and number, because not every code integration has labels
// or assignees: on GitHub they're written as its reflection, never read.

// A spec's pull request already taken by the tick: it doesn't start again.
export const specTaken = (state: SpecPrState | null | undefined) => state === 'in-progress' || state === 'blocked' || state === 'done';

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

// Each spec's pull request of the repo, with its state.
export async function specPrStates(db: Db, repo: string): Promise<Map<number, SpecPrState>> {
  const rows = await db.selectFrom('pr_flags').select(['pr', 'spec_state']).where('repo', '=', repo).where('spec_state', 'is not', null).execute();

  return new Map(rows.map((r) => [r.pr, r.spec_state!]));
}

export async function specPrStateOf(db: Db, repo: string, pr: number): Promise<SpecPrState | null> {
  const row = await db.selectFrom('pr_flags').select('spec_state').where('repo', '=', repo).where('pr', '=', pr).executeTakeFirst();

  return row?.spec_state ?? null;
}

// `ready` hands it to ronin; null forgets it (a pull request closed
// without merging, which never starts).
export async function setSpecPrState(db: Db, repo: string, pr: number, state: SpecPrState | null): Promise<void> {
  await db
    .insertInto('pr_flags')
    .values({ repo, pr, spec_state: state })
    .onConflict((oc) => oc.columns(['repo', 'pr']).doUpdateSet({ spec_state: state, updated_at: sql<string>`now()` }))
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

export async function importSpecStates(db: Db, repo: string, states: Map<number, SpecPrState>): Promise<void> {
  if (states.size === 0) return;

  await db
    .insertInto('pr_flags')
    .values([...states].map(([pr, state]) => ({ repo, pr, spec_state: state })))
    .onConflict((oc) =>
      oc
        .columns(['repo', 'pr'])
        .doUpdateSet({ spec_state: (eb) => eb.ref('excluded.spec_state') })
        .where('pr_flags.spec_state', 'is', null),
    )
    .execute();
}

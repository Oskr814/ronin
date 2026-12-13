import { sql, type Kysely } from 'kysely';

// What ronin decides about a pull request that isn't in the code contract
// (#970): not every code integration has labels or assignees, so it's kept
// here and the labels on GitHub are only its reflection.
//
// - `auto_merge`: merge it as soon as it's approved and green (it was the
//   ronin:auto-merge label). `auto_merge_by`: who turned it on, or null for
//   ronin (a slice PR by default, a request of the portal).
// - `spec_state`: a spec's pull request handed to ronin (`ready`, it was
//   assigning it to ronin's account), and how its start went (`in-progress`,
//   `blocked`, `done`, its state labels). Null on any other pull request.
//
// A migration can't read GitHub: the tick brings what the labels say once
// per repo (domains/model/pr-flags.ts), and from then on decides by this.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('pr_flags')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('auto_merge', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('auto_merge_by', 'text')
    .addColumn('spec_state', 'text', (c) => c.check(sql`spec_state in ('ready', 'in-progress', 'blocked', 'done')`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('pr_flags_pk', ['repo', 'pr'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('pr_flags').execute();
}

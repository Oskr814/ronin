import { sql, type Kysely } from 'kysely';

// What people asked to change on each merged pull request of ronin's (#1341):
// whether it was a problem its review missed. A PR merged before this isn't
// counted: its `asks_state` stays null, and only a new one starts `pending`.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('work_outcomes')
    .addColumn('asks_state', 'text', (c) => c.check(sql`asks_state in ('pending', 'read', 'failed')`))
    .execute();

  await db.schema
    .createTable('review_asks')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('n', 'integer', (c) => c.notNull())
    .addColumn('kind', 'text', (c) => c.notNull().check(sql`kind in ('code', 'screen', 'known', 'repeat', 'other')`))
    // The problem in a line; empty for what isn't one.
    .addColumn('title', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('review_asks_pk', ['repo', 'pr', 'n'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('review_asks').execute();
  await db.schema.alterTable('work_outcomes').dropColumn('asks_state').execute();
}

import { sql, type Kysely } from 'kysely';

// A PR presented by ronin (#479): the walk through its change, part by part,
// for the head it was made at. A new commit leaves it as it was, for the
// tablero to say it's of an earlier version; presenting again makes the
// new head's.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('pr_presentations')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('head_sha', 'text', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('source', 'text')
    .addColumn('data', 'jsonb')
    .addColumn('error', 'text')
    .addColumn('run_ids', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('requested_by', 'text', (c) => c.notNull())
    .addColumn('requested_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('finished_at', 'timestamptz')
    .addPrimaryKeyConstraint('pr_presentations_pk', ['repo', 'pr', 'head_sha'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('pr_presentations').execute();
}

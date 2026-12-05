import { sql, type Kysely } from 'kysely';

// The autonomy of each change of a work (#839), as a portal request keeps
// its own: the level it was looked at with, what ronin would have done in
// shadow and whether the person agreed, the head the gates last read and
// why they failed, until when a tacit one waits, the head ronin approved,
// and when someone stopped it. One row per PR.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('change_autonomy')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('issue_number', 'integer')
    .addColumn('app', 'text', (c) => c.notNull())
    .addColumn('scope', 'text', (c) => c.notNull())
    .addColumn('level', 'text', (c) => c.notNull())
    .addColumn('would_release', 'boolean')
    .addColumn('agreed', 'boolean')
    .addColumn('gated_sha', 'text')
    .addColumn('reasons', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('until', 'timestamptz')
    .addColumn('approved_sha', 'text')
    .addColumn('stopped_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('change_autonomy_pk', ['repo', 'pr'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('change_autonomy').execute();
}

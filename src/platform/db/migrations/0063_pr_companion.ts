import { sql, type Kysely } from 'kysely';

// The companion of a PR (#898): what's asked about lines selected in
// Archivos, and ronin's answer, at the head it was asked on. And, per PR,
// when someone last had it open and when its process last said it's up:
// the process stays while someone looks, and goes when nobody does.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('pr_questions')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('head_sha', 'text', (c) => c.notNull())
    .addColumn('path', 'text', (c) => c.notNull())
    .addColumn('line_from', 'integer')
    .addColumn('line_to', 'integer')
    .addColumn('quote', 'text', (c) => c.notNull())
    .addColumn('question', 'text', (c) => c.notNull())
    .addColumn('answer', 'text')
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('error', 'text')
    .addColumn('cost_usd', 'double precision')
    .addColumn('asked_by', 'text', (c) => c.notNull())
    .addColumn('asked_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('answered_at', 'timestamptz')
    .execute();
  await db.schema.createIndex('pr_questions_pr').on('pr_questions').columns(['repo', 'pr', 'asked_at']).execute();
  await db.schema
    .createTable('pr_companions')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('watched_at', 'timestamptz')
    .addColumn('launched_at', 'timestamptz')
    .addColumn('beat_at', 'timestamptz')
    .addPrimaryKeyConstraint('pr_companions_pk', ['repo', 'pr'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('pr_companions').execute();
  await db.schema.dropTable('pr_questions').execute();
}

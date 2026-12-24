import { sql, type Kysely } from 'kysely';

// What's asked about a part of a PR's presentation (#479), and ronin's
// answer: shared by everyone who walks it. And the parts each person marked
// as convincing ("Me convence"), only theirs.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('presentation_questions')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('head_sha', 'text', (c) => c.notNull())
    .addColumn('path', 'text', (c) => c.notNull())
    .addColumn('part', 'integer', (c) => c.notNull())
    .addColumn('question', 'text', (c) => c.notNull())
    .addColumn('answer', 'text')
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('error', 'text')
    .addColumn('run_id', 'text')
    .addColumn('asked_by', 'text', (c) => c.notNull())
    .addColumn('asked_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('answered_at', 'timestamptz')
    .execute();
  await db.schema.createIndex('presentation_questions_head').on('presentation_questions').columns(['repo', 'pr', 'head_sha']).execute();
  await db.schema
    .createTable('presentation_reviewed')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('head_sha', 'text', (c) => c.notNull())
    .addColumn('path', 'text', (c) => c.notNull())
    .addColumn('part', 'integer', (c) => c.notNull())
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('presentation_reviewed_pk', ['repo', 'pr', 'head_sha', 'path', 'part', 'login'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('presentation_reviewed').execute();
  await db.schema.dropTable('presentation_questions').execute();
}

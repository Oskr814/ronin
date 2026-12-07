import { sql, type Kysely } from 'kysely';

// The light presentation (#898, part 3): the PR's companion makes it, with
// no walk part by part. The questions about a part and the parts marked
// convincing go (the questions are about selected lines now, pr_questions),
// as do the runs and the session of the walk. The walks made are of another
// shape: they go too, and are asked for again.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('presentation_reviewed').execute();
  await db.schema.dropTable('presentation_questions').execute();
  await sql`delete from pr_presentations`.execute(db);
  await sql`alter table pr_presentations drop column agent_session, drop column run_ids`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table pr_presentations add column run_ids jsonb not null default '[]'::jsonb, add column agent_session text`.execute(db);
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

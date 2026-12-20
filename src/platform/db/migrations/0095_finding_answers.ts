import { sql, type Kysely } from 'kysely';

// The answers of the chat that marked a PR's code (#1149, part 5): each
// finding or «covered» mark an answer left or pointed to, by the
// conversation and the person's message it answers. And `talked`: one added
// to the chat or talked about stays shown though its answer isn't the one
// looked at.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('pr_finding_answers')
    .addColumn('finding_id', 'uuid', (c) => c.notNull().references('pr_findings.id').onDelete('cascade'))
    .addColumn('conversation_id', 'text', (c) => c.notNull())
    .addColumn('answer_to', 'integer', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('pr_finding_answers_pk', ['finding_id', 'conversation_id', 'answer_to'])
    .execute();
  await db.schema.createIndex('pr_finding_answers_conversation').on('pr_finding_answers').columns(['conversation_id', 'answer_to']).execute();
  await sql`alter table pr_findings add column talked boolean not null default false`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table pr_findings drop column talked`.execute(db);
  await db.schema.dropTable('pr_finding_answers').execute();
}

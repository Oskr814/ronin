import type { Kysely } from 'kysely';

// A question to a PR's companion goes on (#898): what's asked after an
// answer, in the same thread, points at the question that opened it. When
// what's written there asks for a change, ronin says it and offers to make
// it (proposed_change); the change made from it points back at it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('pr_questions')
    .addColumn('parent_id', 'bigint', (c) => c.references('pr_questions.id').onDelete('cascade'))
    .addColumn('proposed_change', 'text')
    .execute();
  await db.schema
    .alterTable('pr_changes')
    .addColumn('question_id', 'bigint', (c) => c.references('pr_questions.id').onDelete('set null'))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('pr_changes').dropColumn('question_id').execute();
  await db.schema.alterTable('pr_questions').dropColumn('proposed_change').dropColumn('parent_id').execute();
}

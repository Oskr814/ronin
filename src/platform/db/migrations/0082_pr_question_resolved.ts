import type { Kysely } from 'kysely';

// A thread of questions to ronin, resolved as a review's is on GitHub: on
// the question that opens it, who resolved it and when. Null: open. A new
// reply in it opens it again.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('pr_questions').addColumn('resolved_by', 'text').addColumn('resolved_at', 'timestamptz').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('pr_questions').dropColumn('resolved_by').dropColumn('resolved_at').execute();
}

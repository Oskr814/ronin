import type { Kysely } from 'kysely';

// A change asked from the chat over a preview (#898, part 6b): the page of
// the app the person was on, and the element they pointed at, for the agent.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('pr_changes').addColumn('page', 'text').addColumn('pick', 'jsonb').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('pr_changes').dropColumn('pick').dropColumn('page').execute();
}

import type { Kysely } from 'kysely';

// When a deploy's people were told it's live (#462): the dashboard's follower
// and the tick both watch a deploy, and only the one that sets this sends the
// emails.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('deploys').addColumn('notified_at', 'timestamptz').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('deploys').dropColumn('notified_at').execute();
}

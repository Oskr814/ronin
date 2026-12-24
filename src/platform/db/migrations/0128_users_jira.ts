import type { Kysely } from 'kysely';

// Who a person is in each workspace's JIRA (#1371), by the workspace's
// slug, as `users.linear` has it for Linear: the account their delegated
// works are assigned to there.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('users').addColumn('jira', 'jsonb').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('users').dropColumn('jira').execute();
}

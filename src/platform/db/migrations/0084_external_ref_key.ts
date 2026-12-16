import type { Kysely } from 'kysely';

// A thing's key as people read it, where it isn't its id (#1002): a slice's
// issue in Linear (ENG-42) or JIRA (APP-132), whose id there is another.
// The dashboard opens it by its key. Null where the id says it (GitHub's
// owner/repo#122) or nobody needs it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('external_refs').addColumn('key', 'text').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('external_refs').dropColumn('key').execute();
}

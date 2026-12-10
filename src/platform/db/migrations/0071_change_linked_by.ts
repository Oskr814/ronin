import type { Kysely } from 'kysely';

// A pull request someone linked by hand to an issue of another tracker
// (#945): who did it. ronin didn't open it, so nothing else ties it to the
// work; the tick follows it and, when it merges, moves the issue on.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('changes').addColumn('linked_by', 'text').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('changes').dropColumn('linked_by').execute();
}

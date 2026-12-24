import type { Kysely } from 'kysely';

// Turns for a repo's slots (#474): what waits for one says since when and at
// which priority, and a free slot goes to the first in line
// (platform/locks/locks-db.ts's aheadOf), not to whoever asks first.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('lock_waits')
    .addColumn('priority', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('turn', 'timestamptz')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('lock_waits').dropColumn('priority').dropColumn('turn').execute();
}

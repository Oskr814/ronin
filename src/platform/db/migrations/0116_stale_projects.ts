import type { Kysely } from 'kysely';

// A tracker's project the periodic queries saw change (#1293, step 6): its
// page reads it again the next time it's opened, and not every minute.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('tracker_projects')
    .addColumn('stale', 'boolean', (c) => c.notNull().defaultTo(false))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('tracker_projects').dropColumn('stale').execute();
}

import type { Kysely } from 'kysely';

// When a tracker's project is finished (#1352): the sidebar shows the ones
// with something pending, and ronin completes the ones it made.
// - `partial`: it has more issues than the ones read, which may be open.
// - `made_by_ronin`: as its tracker says it (a spec's project, an epic).
// - `completed`: finished in ronin's model, whatever its tracker lets it say.
//   `completed_at`, the last time: it stays when it's open again.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('tracker_projects')
    .addColumn('partial', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('made_by_ronin', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('completed', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('completed_at', 'timestamptz')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('tracker_projects').dropColumn('completed_at').dropColumn('completed').dropColumn('made_by_ronin').dropColumn('partial').execute();
}

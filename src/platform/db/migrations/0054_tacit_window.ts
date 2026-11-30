import type { Kysely } from 'kysely';

// How long a tacit change waits for someone to stop it, per app and scope
// (#739). Null: the default, 24 hours.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('autonomy_levels').addColumn('tacit_hours', 'integer').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('autonomy_levels').dropColumn('tacit_hours').execute();
}

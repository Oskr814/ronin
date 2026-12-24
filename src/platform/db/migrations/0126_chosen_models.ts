import type { Kysely } from 'kysely';

// Which of a gateway's models are used (#1353): `chosen`, the ones someone
// picked, or null while nobody has (all of them); `seen`, the ones the
// gateway had then, so the page tells which came after. Reading the list
// again (0078_agent_models.ts) leaves both as they are.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('agent_models').addColumn('chosen', 'jsonb').addColumn('seen', 'jsonb').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('agent_models').dropColumn('chosen').dropColumn('seen').execute();
}

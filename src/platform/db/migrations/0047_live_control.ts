import type { Kysely } from 'kysely';

// How the dashboard reaches a live session's process (#752): the port of
// its proxy, in the loopback the API and the runner share, and a token only
// they know, for finishing or discarding it from the dashboard.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('live_sessions').addColumn('control_port', 'integer').addColumn('control_token', 'text').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('live_sessions').dropColumn('control_port').dropColumn('control_token').execute();
}

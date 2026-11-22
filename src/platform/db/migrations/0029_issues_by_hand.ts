import { sql, type Kysely } from 'kysely';

// A workspace's issues are chosen by hand (#501, Ajustes → Integraciones):
// "Usar GitHub Issues", or Linear or JIRA later. The import used to set
// them to GitHub on its own; that choice is taken back, so every
// installation makes it, and until it does ronin takes no work in it. What
// there was stays in the events.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    insert into events (source, connection_id, entity_type, entity_id, kind, payload)
    select 'integrations', issues_connection_id, 'workspace', id, 'workspace.issues_unset', '{"by":"migración 0029"}'::jsonb
    from workspaces where issues_connection_id is not null
  `.execute(db);
  await sql`update workspaces set issues_connection_id = null`.execute(db);
}

// What it was: GitHub, the code connection, for those that had one.
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update workspaces set issues_connection_id = code_connection_id where issues_connection_id is null`.execute(db);
}

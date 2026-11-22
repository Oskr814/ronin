import { sql, type Kysely } from 'kysely';

// What the launch left behind (#713):
//
// - The model import read a workspace's repos with the key of its Linear
//   connection (LINEAR_API_KEY_CONNECTION_<id>) and made a connection named
//   after it, with the works' Linear issues on it. Those go back to <id>,
//   and the copy is disabled (its events stay, for history).
// - A work's state went to its issue on a connection that isn't its
//   workspace's tracker (the GitHub issue of a workspace that moved to
//   Linear): GitHub refused it, and the work was left blocked. Those writes
//   are dropped and their blocks closed; from now on the state goes to the
//   tracker (domains/model/reflect.ts, trackerRef).
export async function up(db: Kysely<unknown>): Promise<void> {
  const copies = (
    await sql<{ id: string; target: string }>`
      select copy.id, target.id as target
      from connections copy
      join connections target
        on target.integration = 'linear'
       and copy.config->>'importKey' = 'linear:LINEAR_API_KEY_CONNECTION_' || target.id
      where copy.integration = 'linear' and copy.id <> target.id`.execute(db)
  ).rows;

  for (const { id, target } of copies) {
    // A ref the target already has stays the target's.
    await sql`
      delete from external_refs copy
      using external_refs kept
      where copy.connection_id = ${id} and kept.connection_id = ${target}
        and kept.kind = copy.kind and kept.external_id = copy.external_id`.execute(db);
    await sql`update external_refs set connection_id = ${target} where connection_id = ${id}`.execute(db);
    await sql`
      delete from tracker_items copy
      using tracker_items kept
      where copy.connection_id = ${id} and kept.connection_id = ${target}
        and kept.workspace_id = copy.workspace_id and kept.external_id = copy.external_id`.execute(db);
    await sql`update tracker_items set connection_id = ${target} where connection_id = ${id}`.execute(db);
    await sql`update workspaces set issues_connection_id = ${target} where issues_connection_id = ${id}`.execute(db);
    await sql`delete from sync_cursors where connection_id = ${id}`.execute(db);
    await sql`
      update outbox set state = 'failed', last_error = 'conexión duplicada por la importación', done_at = now()
      where connection_id = ${id} and state in ('pending', 'sending')`.execute(db);
    await sql`update connections set disabled_at = now(), credential_sealed = null where id = ${id}`.execute(db);
  }

  // A work's reflection still waiting for a connection that isn't its tracker.
  await sql`
    update outbox o set state = 'failed', last_error = 'no es el tracker del workspace', done_at = now()
    from works w
    join projects p on p.id = w.project_id
    join workspaces ws on ws.id = p.workspace_id
    where o.entity_type = 'work' and o.entity_id = w.id
      and o.operation in ('issues.reflectState', 'issues.reflectTasks')
      and o.state in ('pending', 'sending')
      and ws.issues_connection_id is not null and o.connection_id <> ws.issues_connection_id`.execute(db);

  // And the blocks those writes left.
  await sql`
    update blocks set resolved_at = now()
    where resolved_at is null and reason = 'write_failed'
      and detail like '%no es un issue de la conexión%'`.execute(db);
}

export async function down(): Promise<void> {
  // The data it moved isn't put back.
}

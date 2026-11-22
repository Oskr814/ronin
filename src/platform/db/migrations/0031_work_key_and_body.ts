import { sql, type Kysely } from 'kysely';

// A work's own key and description (#501, plan B, step B1): the key its
// tracker gives it (owner/repo#552, ENG-12, APP-482), from which its
// branches are named, and the description the planner reads, kept in the
// work so the core doesn't go to GitHub for them. The works there are
// already have their GitHub ref: their key is that one. Their description
// comes with the next pass of the import.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table works add column key text, add column body text`.execute(db);
  await sql`
    update works w set key = r.external_id
    from external_refs r join connections c on c.id = r.connection_id
    where r.entity_type = 'work' and r.entity_id = w.id and r.kind = 'work' and c.integration = 'github'
  `.execute(db);
  await sql`create index works_key on works (workspace_id, key)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index works_key`.execute(db);
  await sql`alter table works drop column key, drop column body`.execute(db);
}

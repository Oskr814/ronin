import { sql, type Kysely } from 'kysely';

// The work a run was for (#501, B6b): the dashboard joins a run to its
// work by it, not by an issue number of GitHub that a work of another
// tracker doesn't have. Without a foreign key, as the run's other columns:
// a run's row is its record, and outlives what it ran for. The runs there were of an issue of their repo: they
// get the work whose issue it is, when the model has it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table runs add column work_id bigint`.execute(db);
  await sql`
    update runs r set work_id = x.entity_id
    from external_refs x
    where r.issue_number is not null and x.entity_type = 'work' and x.kind = 'work' and x.external_id = r.repo || '#' || r.issue_number
  `.execute(db);
  await sql`create index runs_work on runs (work_id)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index runs_work`.execute(db);
  await sql`alter table runs drop column work_id`.execute(db);
}

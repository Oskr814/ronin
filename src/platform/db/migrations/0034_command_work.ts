import { sql, type Kysely } from 'kysely';

// What's asked from the tablero on a work of another tracker (#501, B7c): a
// /spec on a Linear issue has no GitHub number, so a command is for an
// issue or PR of its repo (`number`) or for a work of the model
// (`work_id`), at least one of them. Without a foreign key, as runs.work_id:
// a command's row is its record.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table commands add column work_id bigint`.execute(db);
  await sql`alter table commands alter column number drop not null`.execute(db);
  await sql`alter table commands add constraint commands_target check (number is not null or work_id is not null)`.execute(db);
  await sql`create index commands_work on commands (work_id) where work_id is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index commands_work`.execute(db);
  await sql`alter table commands drop constraint commands_target`.execute(db);
  await sql`delete from commands where number is null`.execute(db);
  await sql`alter table commands alter column number set not null`.execute(db);
  await sql`alter table commands drop column work_id`.execute(db);
}

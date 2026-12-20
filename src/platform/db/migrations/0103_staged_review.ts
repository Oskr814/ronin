import { sql, type Kysely } from 'kysely';

// The internal review of a staged change, before ronin publishes it
// (#1220): the commit it ended on, whether it ran, and what the pull
// request's status says once it's open.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table staged_changes
      add column reviewed_sha text,
      add column review_failed boolean not null default false,
      add column review_note text
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table staged_changes drop column reviewed_sha, drop column review_failed, drop column review_note`.execute(db);
}

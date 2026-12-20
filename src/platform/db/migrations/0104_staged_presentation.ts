import { sql, type Kysely } from 'kysely';

// The presentation of a staged change, made before it's published (#1220),
// on the commit its review ended on: what Archivos shows, with its findings,
// from the moment the pull request is open. Or why it couldn't be made.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table staged_changes add column presentation jsonb`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table staged_changes drop column presentation`.execute(db);
}

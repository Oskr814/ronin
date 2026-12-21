import { sql, type Kysely } from 'kysely';

// What the internal review of a staged change leaves open for a person
// (#1244): its findings on the commit it ended on, kept with the change
// until its pull request is open and they go to pr_findings.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table staged_changes add column review_findings jsonb`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table staged_changes drop column review_findings`.execute(db);
}

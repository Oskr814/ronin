import { sql, type Kysely } from 'kysely';

// What the review says of a finding besides its text: how grave it is, how
// sure it is, and the fix it suggests, with its code. Null on the ones
// before, and on what the review didn't say.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table pr_findings
      add column severity text check (severity in ('critical', 'important', 'minor')),
      add column confidence text check (confidence in ('high', 'medium')),
      add column fix text,
      add column fix_code text
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table pr_findings drop column severity, drop column confidence, drop column fix, drop column fix_code`.execute(db);
}

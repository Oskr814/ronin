import { sql, type Kysely } from 'kysely';

// An answer of the spec asks up to four questions at once (#1219), and what
// it says between steps goes apart from it, folded with the steps.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    alter table spec_messages
      add column questions jsonb not null default '[]'::jsonb,
      add column later integer not null default 0,
      add column said text not null default ''
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table spec_messages drop column questions, drop column later, drop column said`.execute(db);
}

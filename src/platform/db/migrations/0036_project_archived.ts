import { sql, type Kysely } from 'kysely';

// A repo taken out of ronin from Ajustes (#662): its project stays, with its
// works and their history, but ronin no longer works on it. Added again, it
// comes back as it was.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table projects add column archived_at timestamptz`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table projects drop column archived_at`.execute(db);
}

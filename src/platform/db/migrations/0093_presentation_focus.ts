import { sql, type Kysely } from 'kysely';

// An analysis asked for in the chat (#1149, part 3): what the person asked
// to look at above all, for the companion's prompt, and the conversation it
// was asked in, where ronin says how many findings it left when it ends.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table pr_presentations add column focus text, add column asked_in text`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table pr_presentations drop column focus, drop column asked_in`.execute(db);
}

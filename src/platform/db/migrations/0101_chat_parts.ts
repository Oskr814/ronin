import { sql, type Kysely } from 'kysely';

// One chat for a spec and its parts (#1209): each keeps its conversation,
// and when it closes (its PR merged, the spec approved) the chat folds what
// was said up to then, with a summary for the team and for the next part.
// `closed_n`: its last message when it closed; what's written after it isn't
// folded. `summary`: null while there's none, '' when it couldn't be made.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table conversations add column closed_at timestamptz, add column closed_n integer, add column summary text`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table conversations drop column closed_at, drop column closed_n, drop column summary`.execute(db);
}

import { sql, type Kysely } from 'kysely';

// The skill preview-data is prepare-data now (#1072): what a workspace
// wrote for it goes with it, every version.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`update skill_instructions set skill = 'prepare-data' where skill = 'preview-data'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update skill_instructions set skill = 'preview-data' where skill = 'prepare-data'`.execute(db);
}

import { sql, type Kysely } from 'kysely';

// What a workspace adds to ronin's skills (#739): instructions of its own,
// appended to a skill (or to every run, skill '*'), without editing the
// skill, which keeps coming with each version of ronin. Every change is a
// new row with the next version: the history is the table, and a run
// records which version it used. An empty text takes it away.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('skill_instructions')
    .addColumn('workspace', 'text', (c) => c.notNull())
    .addColumn('skill', 'text', (c) => c.notNull())
    .addColumn('version', 'integer', (c) => c.notNull())
    .addColumn('text', 'text', (c) => c.notNull())
    .addColumn('by', 'text', (c) => c.notNull())
    .addColumn('at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('skill_instructions_pk', ['workspace', 'skill', 'version'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('skill_instructions').execute();
}

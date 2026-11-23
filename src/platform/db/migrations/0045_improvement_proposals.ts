import { sql, type Kysely } from 'kysely';

// What the periodic review proposes (#739): a guideline for the product's
// repo, an instruction for one of the workspace's skills, or a change to
// ronin itself, each with why and the cases behind it. Nothing changes until
// a person applies it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('improvement_proposals')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('workspace', 'text')
    // 'guideline', 'instruction' or 'ronin'.
    .addColumn('kind', 'text', (c) => c.notNull())
    // The file (guideline), the skill (instruction), or what of ronin.
    .addColumn('target', 'text', (c) => c.notNull())
    .addColumn('change', 'text', (c) => c.notNull())
    .addColumn('why', 'text', (c) => c.notNull())
    .addColumn('cases', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('open'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('decided_by', 'text')
    .addColumn('decided_at', 'timestamptz')
    .addColumn('result', 'text')
    .execute();
  await db.schema.createIndex('improvement_proposals_repo').on('improvement_proposals').columns(['repo', 'status', 'created_at']).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('improvement_proposals').execute();
}

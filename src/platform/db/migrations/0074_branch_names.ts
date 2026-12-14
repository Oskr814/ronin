import { sql, type Kysely } from 'kysely';

// The name a branch of ronin has on the repository when the repository's
// rules ask for another one (#991): ronin keeps calling it by its own name
// (`ronin/<id>/slice-N`, domains/model/stack.ts), which says whose work it
// is and in what order, and this says what it's called on origin
// (`feat/eng-12-exportar-pedidos`). One row per branch the agent renamed;
// a branch that kept ronin's name has none.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('branch_names')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('ronin_branch', 'text', (c) => c.notNull())
    .addColumn('branch', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('branch_names_pk', ['repo', 'ronin_branch'])
    .addUniqueConstraint('branch_names_branch', ['repo', 'branch'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('branch_names').execute();
}

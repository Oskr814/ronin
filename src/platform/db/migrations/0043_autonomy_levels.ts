import { sql, type Kysely } from 'kysely';

// How much review each scope of an app needs (#739): review (as before),
// shadow (as before, noting what ronin would have done), tacit (it goes
// on unless someone stops it in time) or free. No row: review. A person
// raises it; ronin lowers it at once when something goes wrong.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('autonomy_levels')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('app', 'text', (c) => c.notNull())
    .addColumn('scope', 'text', (c) => c.notNull())
    .addColumn('level', 'text', (c) => c.notNull())
    .addColumn('since', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('by', 'text', (c) => c.notNull())
    .addColumn('why', 'text')
    .addPrimaryKeyConstraint('autonomy_levels_pk', ['repo', 'app', 'scope'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('autonomy_levels').execute();
}

import type { Kysely } from 'kysely';

// A spec's prototype is HTML and CSS (#931): a file of the spec's folder,
// written by an agent of its own after the app's DESIGN.md, with no app
// brought up. Each change is a version of the same file: the last one stays
// here, for the dashboard to show it. The earlier ones (#801) keep their
// images and their diff.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('spec_prototypes')
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('html', 'text')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('spec_prototypes').dropColumn('version').dropColumn('html').execute();
}

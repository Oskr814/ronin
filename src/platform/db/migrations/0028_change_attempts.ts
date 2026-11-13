import type { Kysely } from 'kysely';

// A change keeps its attempts (#501, S3 step 3): fix-review, fix-e2e and
// waiting for the base's retarget count against its limits per change, as
// the ronin:attempts-N label of the PR does today. The planner decides with
// them; the import fills them from that label and the double write as they
// happen.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('changes')
    .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('changes').dropColumn('attempts').execute();
}

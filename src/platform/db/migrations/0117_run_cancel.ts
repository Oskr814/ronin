import type { Kysely } from 'kysely';

// A run a person asked to cancel (#1192): who and when. Its process sees it
// and cuts its agent; how it ended is its outcome.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('runs').addColumn('cancel_asked_by', 'text').addColumn('cancel_asked_at', 'timestamptz').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('runs').dropColumn('cancel_asked_by').dropColumn('cancel_asked_at').execute();
}

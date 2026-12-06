import { sql, type Kysely } from 'kysely';

// The hourly import to the model is gone (#838): what it left behind goes
// too. Its jobs, so none queued waits forever for a runner that no longer
// takes them, and its cursors (sync_cursors, scope `model-import:<repo>`).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`delete from jobs where kind = 'model-import'`.execute(db);
  await sql`delete from sync_cursors where scope like 'model-import:%'`.execute(db);
}

// Nothing to bring back: the import isn't there to use them.
export async function down(): Promise<void> {}

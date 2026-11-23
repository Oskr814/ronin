import type { Kysely } from 'kysely';

// What a live session leaves when it closes without being finished (#752):
// for inactivity, closed by an administrator, or cut. Its pending changes go
// to a branch apart, without touching the PR, until its owner takes them
// up again, applies them to the PR or discards them.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('live_sessions')
    // The branch on GitHub and the commit on it.
    .addColumn('leftover_branch', 'text')
    .addColumn('leftover_sha', 'text')
    // 'kept' until 'resumed', 'applied' or 'discarded'.
    .addColumn('leftover_state', 'text')
    // Why it closed that way: 'idle', 'closed' (by an administrator, `closed_by`), 'lost'.
    .addColumn('close_reason', 'text')
    .addColumn('closed_by', 'text')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('live_sessions')
    .dropColumn('leftover_branch')
    .dropColumn('leftover_sha')
    .dropColumn('leftover_state')
    .dropColumn('close_reason')
    .dropColumn('closed_by')
    .execute();
}

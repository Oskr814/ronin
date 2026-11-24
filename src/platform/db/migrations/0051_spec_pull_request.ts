import type { Kysely } from 'kysely';

// A spec's pull request (#772): asked for by someone of the team, opened by
// the spec's process after it checks the spec, and the commit each answer
// pushes to it after that.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('spec_sessions')
    // 'requested' (someone asked for it), 'opening' (the process is on it), 'open'.
    .addColumn('pr_state', 'text')
    .addColumn('pr_requested_by', 'text')
    // The branch's head on GitHub as ronin last pushed it.
    .addColumn('head_sha', 'text')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('spec_sessions').dropColumn('head_sha').dropColumn('pr_requested_by').dropColumn('pr_state').execute();
}

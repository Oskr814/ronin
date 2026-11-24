import { sql, type Kysely } from 'kysely';

// A spec's conversation (#772): someone of the team asks for the spec of an
// issue, and ronin and the team talk it through in the issue's page while
// ronin writes it in a checkout of its own, until someone opens its pull
// request; the conversation goes on there until it's merged.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('spec_sessions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('repo', 'text', (c) => c.notNull())
    // The issue, as its branch names it: a GitHub issue's number, or a
    // work's key in lowercase (slices/stack.ts's BranchId).
    .addColumn('issue', 'text', (c) => c.notNull())
    .addColumn('issue_number', 'integer')
    .addColumn('issue_key', 'text', (c) => c.notNull())
    // Its work in the model, when it has one.
    .addColumn('work_id', 'text')
    // The dashboard's item it was asked from.
    .addColumn('item', 'text', (c) => c.notNull())
    .addColumn('app_name', 'text')
    .addColumn('requested_by', 'text', (c) => c.notNull())
    // 'starting' (its process is on its way), 'open' (its process is up),
    // 'idle' (no process: the next message starts one), 'closed'.
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('starting'))
    // How it ended: 'merged', 'stopped', 'failed'.
    .addColumn('outcome', 'text')
    .addColumn('branch', 'text', (c) => c.notNull())
    .addColumn('base_sha', 'text')
    // Where the spec goes in the checkout: docs/ronin/specs/<date>-<topic>.
    .addColumn('spec_dir', 'text', (c) => c.notNull())
    .addColumn('checkout', 'text')
    .addColumn('pid', 'integer')
    // The agent's own session, for a later process to resume it.
    .addColumn('agent_session', 'text')
    // The draft, file by file, as the last answer left it.
    .addColumn('files', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('pr_number', 'integer')
    .addColumn('cost_usd', 'double precision', (c) => c.notNull().defaultTo(0))
    .addColumn('agent_ms', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('error', 'text')
    .addColumn('stopped_by', 'text')
    .addColumn('started_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    // The last message, either side's: an hour without one ends its process.
    .addColumn('active_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ended_at', 'timestamptz')
    .execute();
  // At most one that isn't closed per issue.
  await sql`create unique index spec_sessions_one_open on spec_sessions (repo, issue) where status <> 'closed'`.execute(db);

  // A message of the conversation, the team's or ronin's.
  await db.schema
    .createTable('spec_messages')
    .addColumn('session_id', 'text', (c) => c.notNull().references('spec_sessions.id').onDelete('cascade'))
    .addColumn('n', 'integer', (c) => c.notNull())
    // 'ronin', or the login of who wrote it.
    .addColumn('author', 'text', (c) => c.notNull())
    .addColumn('text', 'text', (c) => c.notNull())
    // The team's: { name, type, size, path } each.
    .addColumn('attachments', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    // The team's: 'queued' (for the next turn), 'taken', 'done'. ronin's:
    // 'working', 'done', 'failed', and 'notice' for a line that isn't an answer.
    .addColumn('status', 'text', (c) => c.notNull())
    // ronin's: what it did while answering, the answers it suggests, and the
    // sections of the spec it changed.
    .addColumn('steps', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('suggestions', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('changed', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ended_at', 'timestamptz')
    .addPrimaryKeyConstraint('spec_messages_pk', ['session_id', 'n'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('spec_messages').execute();
  await db.schema.dropTable('spec_sessions').execute();
}

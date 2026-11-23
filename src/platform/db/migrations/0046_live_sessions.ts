import { sql, type Kysely } from 'kysely';

// Live edit sessions on a preview (#752): someone asks for changes in a chat
// over the running app, an agent applies them in the preview's checkout, and
// they stay pending until the session is finished (one commit) or discarded.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('live_sessions')
    .addColumn('id', 'text', (c) => c.primaryKey())
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr_number', 'integer', (c) => c.notNull())
    // Who opened it: the only one who asks for changes, finishes or discards.
    .addColumn('owner', 'text', (c) => c.notNull())
    // 'starting', 'open', 'finishing', 'closed'.
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('starting'))
    // How it ended: 'committed', 'amended', 'discarded', 'failed', 'lost'.
    .addColumn('outcome', 'text')
    // The PR's head when it started: what the pending changes are on.
    .addColumn('base_sha', 'text')
    .addColumn('head_ref', 'text')
    .addColumn('app_name', 'text')
    .addColumn('preview_url', 'text')
    .addColumn('pid', 'integer')
    // The pending changes, file by file, as the last request left them.
    .addColumn('files', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('requests', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('cost_usd', 'double precision', (c) => c.notNull().defaultTo(0))
    .addColumn('agent_ms', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('commit_sha', 'text')
    .addColumn('error', 'text')
    .addColumn('started_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('active_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ended_at', 'timestamptz')
    .execute();
  // At most one session that isn't closed per preview.
  await sql`create unique index live_sessions_one_open on live_sessions (repo, pr_number) where status <> 'closed'`.execute(db);

  // One request of a session: what was asked, the steps the agent took and its answer.
  await db.schema
    .createTable('live_requests')
    .addColumn('session_id', 'text', (c) => c.notNull().references('live_sessions.id').onDelete('cascade'))
    .addColumn('n', 'integer', (c) => c.notNull())
    .addColumn('text', 'text', (c) => c.notNull())
    // The element of the page it points at, if one was picked.
    .addColumn('pick', 'jsonb')
    // 'working', 'done', 'stopped', 'failed', 'undone'.
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('working'))
    .addColumn('steps', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('reply', 'text')
    .addColumn('started_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ended_at', 'timestamptz')
    .addPrimaryKeyConstraint('live_requests_pk', ['session_id', 'n'])
    .execute();

  // The links of one use the dashboard makes to enter a session's preview:
  // their hash, never the token itself.
  await db.schema
    .createTable('live_tokens')
    .addColumn('hash', 'text', (c) => c.primaryKey())
    .addColumn('session_id', 'text', (c) => c.notNull().references('live_sessions.id').onDelete('cascade'))
    .addColumn('login', 'text', (c) => c.notNull())
    // 'owner' writes; 'viewer' only sees.
    .addColumn('role', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'timestamptz', (c) => c.notNull())
    .addColumn('used_at', 'timestamptz')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('live_tokens').execute();
  await db.schema.dropTable('live_requests').execute();
  await db.schema.dropTable('live_sessions').execute();
}

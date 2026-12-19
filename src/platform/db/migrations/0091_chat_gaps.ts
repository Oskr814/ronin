import { sql, type Kysely } from 'kysely';

// What was asked for in a chat and ronin couldn't do (#1143): noted by the
// agent, or by its session when `ronin-act` refused an action. Only data, to
// see later what ronin lacks; nothing shows it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('chat_gaps')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    // Null for a repository in no workspace.
    .addColumn('workspace_id', 'bigint', (c) => c.references('workspaces.id').onDelete('cascade'))
    // One of the two: the chat's conversation, or the spec's session.
    .addColumn('conversation_id', 'uuid', (c) => c.references('conversations.id').onDelete('set null'))
    .addColumn('spec_session_id', 'text', (c) => c.references('spec_sessions.id').onDelete('set null'))
    // The dashboard's id (owner/repo#12); null in the workspace's chat.
    .addColumn('item', 'text')
    // The person's message that asked, in that conversation or spec: its
    // number never changes (only an answer of ronin's moves).
    .addColumn('message_n', 'integer')
    // Who asked.
    .addColumn('login', 'text', (c) => c.notNull())
    // In their words; null when ronin refused it on its own.
    .addColumn('asked', 'text')
    .addColumn('why', 'text', (c) => c.notNull().check(sql`why in ('no-action', 'scope', 'failed', 'rejected')`))
    // What ronin would need.
    .addColumn('would', 'text')
    // Only of 'rejected': the action it tried.
    .addColumn('action', 'text')
    // Who answered, and the model it was asked for; null, the agent's default.
    .addColumn('agent', 'text')
    .addColumn('model', 'text')
    .addCheckConstraint('chat_gaps_what', sql`case when why = 'rejected' then action is not null else asked is not null end`)
    .execute();
  await db.schema.createIndex('chat_gaps_workspace').on('chat_gaps').columns(['workspace_id', 'created_at']).execute();
  await db.schema.createIndex('chat_gaps_created').on('chat_gaps').column('created_at').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('chat_gaps').execute();
}

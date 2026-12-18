import { sql, type Kysely } from 'kysely';

// The chat with ronin (#1079): an item's conversation, the team's, shared by
// an issue and its PR; or a person's own in a workspace. Each person talks
// in it to a session of ronin of their own, with its model, its mode and
// its context.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('conversations')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    // 'item' or 'workspace'.
    .addColumn('kind', 'text', (c) => c.notNull())
    // The item's; in a workspace's, the one ronin reads.
    .addColumn('repo', 'text')
    // Only a workspace's: its workspace, and the login of whose it is.
    .addColumn('workspace_id', 'bigint', (c) => c.references('workspaces.id').onDelete('cascade'))
    .addColumn('owner', 'text')
    .addColumn('title', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('active_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    // A personal one always says whose it is, and an item's never does: who can read it hangs on it.
    .addCheckConstraint(
      'conversations_kind',
      sql`(kind = 'item' and repo is not null and workspace_id is null and owner is null)
        or (kind = 'workspace' and workspace_id is not null and owner is not null)`,
    )
    .execute();
  await sql`create index conversations_history on conversations (workspace_id, owner, active_at desc, id desc) where kind = 'workspace'`.execute(db);

  // The items that open a conversation: an issue and its PR, the same one.
  await db.schema
    .createTable('conversation_items')
    // The dashboard's id: owner/repo#12, or <workspace>/ENG-12.
    .addColumn('item', 'text', (c) => c.primaryKey())
    .addColumn('conversation_id', 'uuid', (c) => c.notNull().references('conversations.id').onDelete('cascade'))
    // 'issue' or 'change'.
    .addColumn('kind', 'text', (c) => c.notNull().check(sql`kind in ('issue', 'change')`))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex('conversation_items_conversation').on('conversation_items').column('conversation_id').execute();

  await db.schema
    .createTable('conversation_messages')
    .addColumn('conversation_id', 'uuid', (c) => c.notNull().references('conversations.id').onDelete('cascade'))
    .addColumn('n', 'integer', (c) => c.notNull())
    // The page's own id of a message it sent: sent again, it isn't written twice.
    .addColumn('client_id', 'text')
    // 'person', 'ronin' or 'system' (a line of the conversation's own).
    .addColumn('kind', 'text', (c) => c.notNull().check(sql`kind in ('person', 'ronin', 'system')`))
    // The login of who wrote it; null for ronin's and the system's.
    .addColumn('author', 'text')
    // Whose session of ronin it's for, or from.
    .addColumn('session_login', 'text')
    // ronin's: the message it answers.
    .addColumn('reply_to', 'integer')
    .addColumn('text', 'text', (c) => c.notNull())
    // As a spec's (0050): 'queued', 'told', 'taken', 'working', 'done', 'failed', 'notice'.
    .addColumn('status', 'text', (c) => c.notNull())
    // A person's: 'ask' or 'change', and the skill it was sent with.
    .addColumn('mode', 'text')
    .addColumn('skill', 'text')
    .addColumn('steps', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('attachments', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    // The comments and lines of code it refers to.
    .addColumn('refs', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    // The page it was sent from: its path and query, never the host.
    .addColumn('page_url', 'text')
    // What ronin proposes or asks to choose.
    .addColumn('card', 'jsonb')
    // The system's: what happened, { code, data }.
    .addColumn('event', 'jsonb')
    // Only this person sees it (their context compacted); null, everyone.
    .addColumn('visible_to', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ended_at', 'timestamptz')
    .addPrimaryKeyConstraint('conversation_messages_pk', ['conversation_id', 'n'])
    .execute();
  await sql`create unique index conversation_messages_client on conversation_messages (conversation_id, client_id) where client_id is not null`.execute(db);

  // Each person's session of ronin in a conversation, and up to where they read it.
  await db.schema
    .createTable('conversation_sessions')
    .addColumn('conversation_id', 'uuid', (c) => c.notNull().references('conversations.id').onDelete('cascade'))
    .addColumn('login', 'text', (c) => c.notNull())
    // 'idle' (no process: the next message starts one), 'starting', 'open'.
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('idle'))
    .addColumn('pid', 'integer')
    // The agent it talks to, its own session there and the checkout it was made in: what --resume needs.
    .addColumn('agent', 'text')
    .addColumn('agent_session', 'text')
    .addColumn('checkout', 'text')
    // What the person chose; a null model or effort is the workspace's.
    .addColumn('mode', 'text', (c) => c.notNull().defaultTo('ask'))
    .addColumn('model', 'text')
    .addColumn('effort', 'text')
    // Tokens; null while the agent doesn't say.
    .addColumn('context_used', 'integer')
    .addColumn('context_window', 'integer')
    // The message its context starts at, and the last one it knows of.
    .addColumn('context_from', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('told_n', 'integer', (c) => c.notNull().defaultTo(0))
    // The last message the person read.
    .addColumn('read_n', 'integer', (c) => c.notNull().defaultTo(0))
    // Why it waits (a run on the branch, the quota); null when it doesn't.
    .addColumn('waiting', 'jsonb')
    .addColumn('cost_usd', 'double precision', (c) => c.notNull().defaultTo(0))
    .addColumn('agent_ms', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('error', 'text')
    .addColumn('active_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('conversation_sessions_pk', ['conversation_id', 'login'])
    .execute();

  // The message of a chat a change was made from; null for the companion's.
  await db.schema.alterTable('pr_changes').addColumn('conversation_id', 'uuid').addColumn('message_n', 'integer').execute();
  await db.schema
    .alterTable('pr_changes')
    .addForeignKeyConstraint('pr_changes_message', ['conversation_id', 'message_n'], 'conversation_messages', ['conversation_id', 'n'])
    .onDelete('set null')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('pr_changes').dropConstraint('pr_changes_message').execute();
  await db.schema.alterTable('pr_changes').dropColumn('conversation_id').dropColumn('message_n').execute();
  await db.schema.dropTable('conversation_sessions').execute();
  await db.schema.dropTable('conversation_messages').execute();
  await db.schema.dropTable('conversation_items').execute();
  await db.schema.dropTable('conversations').execute();
}

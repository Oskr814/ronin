import { sql, type Kysely } from 'kysely';

// What ronin asks for from the chat (#1081): the same as a button of the
// item's page. The session leaves it here, `asking`; the API checks it
// against the page's list, for who wrote the message, and does it or leaves
// it as a card that person confirms. Every step is a conditional update.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('chat_actions')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('conversation_id', 'uuid', (c) => c.notNull().references('conversations.id').onDelete('cascade'))
    // The person's message it came from; it follows it if its number changes.
    .addColumn('message_n', 'integer')
    // The item's page: its repo, and the dashboard's id (owner/repo#12).
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('item', 'text', (c) => c.notNull())
    // The chat's name (pr.close), the list's id (close-pr) and what the agent gave.
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('action', 'text', (c) => c.notNull())
    .addColumn('input', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    // Who wrote the message: set by the session's process, never by the agent.
    .addColumn('asked_by', 'text', (c) => c.notNull())
    // The PR's commit when the card was left: one that moves makes it stale.
    .addColumn('head_sha', 'text')
    // What the card shows: title, button, text and notes.
    .addColumn('card', 'jsonb')
    .addColumn('status', 'text', (c) =>
      c.notNull().check(sql`status in ('asking', 'refused', 'running', 'pending', 'done', 'failed', 'cancelled', 'replaced', 'stale')`),
    )
    // Who confirmed or cancelled it, or did it with the page's button; how it ended.
    .addColumn('decided_by', 'text')
    .addColumn('result', 'jsonb')
    .addColumn('error', 'text')
    .addForeignKeyConstraint('chat_actions_message', ['conversation_id', 'message_n'], 'conversation_messages', ['conversation_id', 'n'], (fk) =>
      fk.onUpdate('cascade').onDelete('cascade'),
    )
    .execute();
  // One card of the same action on the same page waiting, per conversation.
  await sql`create unique index chat_actions_one_pending on chat_actions (conversation_id, action, item) where status = 'pending'`.execute(db);
  await db.schema.createIndex('chat_actions_conversation').on('chat_actions').columns(['conversation_id', 'created_at']).execute();
  // What the API takes when it starts, or when it missed a notice.
  await sql`create index chat_actions_open on chat_actions (created_at) where status in ('asking', 'running')`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('chat_actions').execute();
}

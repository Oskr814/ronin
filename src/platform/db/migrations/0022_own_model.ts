import { sql, type Kysely } from 'kysely';

// ronin's own model (#501, docs/INTEGRATIONS.md §3–§7): what ronin keeps as
// its own instead of reading it from GitHub's labels. Nothing reads or
// writes it yet: the import from the labels (§8, step 1) fills it and
// compares it against GitHub, and ronin goes on deciding with the labels
// until a project switches over.
//
// The ids are ronin's. What an integration calls a thing lives in
// external_refs, with the connection it came through: two JIRA sites can
// both have an APP-482.
// No `blocked`: a work is blocked while it has an open block (blocks), and
// stays in the state it was in, so unblocking it needs nothing to remember.
const WORK_STATES = ['new', 'ready', 'in_progress', 'in_review', 'done', 'discarded'];
// Where a work came from. Today, the labels ronin:issue-fix (assigned),
// ronin:portal (request: the work of a request, in request_id) and ronin:propuesta (exploration); a spec's tracking
// issue has none of its own. Whether an exploration's issue was a finding or an
// idea (ronin:idea) is the work's, in its options, not where it came from.
const WORK_ORIGINS = ['assigned', 'spec', 'request', 'exploration'];
const TASK_STATES = ['pending', 'in_progress', 'in_review', 'merged', 'discarded'];
const CHANGE_STATES = ['open', 'merged', 'closed'];
const ROLES = ['issues', 'code', 'agent', 'notify', 'access'];
const ACTOR_PROFILES = ['app', 'service_account', 'personal'];
const OUTBOX_STATES = ['pending', 'sending', 'done', 'failed'];
const ENTITIES = ['work', 'task', 'change', 'request', 'user', 'comment'];

const inList = (column: string, values: string[]) => sql.raw(`${column} in (${values.map((v) => `'${v}'`).join(', ')})`);

export async function up(db: Kysely<unknown>): Promise<void> {
  // The people. ronin is not one of them (§5): a work is delegated to ronin
  // with one of these as its responsible.
  await db.schema
    .createTable('users')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('disabled_at', 'timestamptz')
    .execute();

  // A person's account in an integration, linked by logging in with it,
  // never guessed from an email (§5). `site` tells apart the instances of
  // one integration whose ids don't share a namespace (a JIRA site, a
  // Linear workspace); '' where they do (github.com).
  await db.schema
    .createTable('identity_accounts')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('user_id', 'bigint', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('integration', 'text', (c) => c.notNull())
    .addColumn('site', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('external_id', 'text', (c) => c.notNull())
    .addColumn('login', 'text')
    .addColumn('linked_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('identity_accounts_external', ['integration', 'site', 'external_id'])
    .execute();
  await db.schema.createIndex('identity_accounts_user').on('identity_accounts').column('user_id').execute();

  // An integration with its credential (§4): «Linear · workspace Acme»,
  // «Claude · API key del equipo». Of the installation, so two workspaces
  // can share one; a personal agent (owner_user_id) is only its owner's,
  // and its credential never reaches the server (credential_sealed null).
  // The credential is sealed (crypto/sealed.ts), never in the clear.
  await db.schema
    .createTable('connections')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('integration', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('roles', sql`text[]`, (c) => c.notNull())
    .addColumn('actor_profile', 'text', (c) => c.check(inList('actor_profile', ACTOR_PROFILES)))
    .addColumn('owner_user_id', 'bigint', (c) => c.references('users.id'))
    .addColumn('credential_kind', 'text')
    .addColumn('credential_sealed', 'text')
    .addColumn('config', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('disabled_at', 'timestamptz')
    .addCheckConstraint('connections_roles', sql`roles <@ array[${sql.raw(ROLES.map((r) => `'${r}'`).join(', '))}]::text[] and cardinality(roles) > 0`)
    .execute();

  // A team's space (§4): one source of issues, one of code, and N agents
  // (workspace_agents). The default agent runs what has no person behind
  // it (the nightly exploration); without one, that doesn't run.
  await db.schema
    .createTable('workspaces')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('slug', 'text', (c) => c.notNull().unique())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('issues_connection_id', 'bigint', (c) => c.references('connections.id'))
    .addColumn('issues_scope', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('code_connection_id', 'bigint', (c) => c.references('connections.id'))
    .addColumn('default_agent_connection_id', 'bigint', (c) => c.references('connections.id'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();

  await db.schema
    .createTable('workspace_members')
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('user_id', 'bigint', (c) => c.notNull().references('users.id').onDelete('cascade'))
    .addColumn('role', 'text', (c) => c.notNull().check(inList('role', ['admin', 'member'])))
    .addColumn('joined_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('workspace_members_pk', ['workspace_id', 'user_id'])
    .execute();

  // The workspace's agents, and who may use each (agent_grants): everyone,
  // a role, or a person. A personal agent is never one of these.
  await db.schema
    .createTable('workspace_agents')
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('connection_id', 'bigint', (c) => c.notNull().references('connections.id'))
    .addPrimaryKeyConstraint('workspace_agents_pk', ['workspace_id', 'connection_id'])
    .execute();

  await db.schema
    .createTable('agent_grants')
    .addColumn('workspace_id', 'bigint', (c) => c.notNull())
    .addColumn('connection_id', 'bigint', (c) => c.notNull())
    .addColumn('subject_type', 'text', (c) => c.notNull().check(inList('subject_type', ['all', 'role', 'user'])))
    .addColumn('subject', 'text', (c) => c.notNull().defaultTo(''))
    .addPrimaryKeyConstraint('agent_grants_pk', ['workspace_id', 'connection_id', 'subject_type', 'subject'])
    .addForeignKeyConstraint('agent_grants_agent', ['workspace_id', 'connection_id'], 'workspace_agents', ['workspace_id', 'connection_id'], (fk) =>
      fk.onDelete('cascade'),
    )
    .execute();

  // A code repo in a workspace (today, an entry of repos.json): `repo` is
  // its name in the code connection, `config` the rest of the entry.
  await db.schema
    .createTable('projects')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id'))
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('config', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('projects_repo', ['workspace_id', 'repo'])
    .execute();

  // The tracker's inbox (§3): a read-only cache of the issues ronin sees
  // but doesn't work on, filled from changedSince. No state of ronin's:
  // delegating one makes its work.
  // Its issue is kept here, not in external_refs: delegating it gives that
  // same issue to its work, and external_refs has each external thing once.
  await db.schema
    .createTable('tracker_items')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('connection_id', 'bigint', (c) => c.notNull().references('connections.id'))
    .addColumn('external_id', 'text', (c) => c.notNull())
    .addColumn('key', 'text')
    .addColumn('url', 'text')
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('state', 'text')
    .addColumn('assignee', 'text')
    .addColumn('data', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('updated_externally_at', 'timestamptz')
    .addColumn('synced_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('tracker_items_external', ['workspace_id', 'connection_id', 'external_id'])
    .execute();

  // What someone asked for from outside the team (#509): today through the
  // request portal, tomorrow through the API that replaces it, which is a
  // client like any other. Of ronin, not of a channel: the portal's own
  // table (portal_requests) goes with the portal, and the import copies its
  // requests here (legacy_portal_number). Whoever asked is the integrator's
  // to say (requester_*), not a user of ronin. Its states and the rest of
  // the cycle (questions, proposal, approval) are #509's to design: kept in
  // `data` until then.
  await db.schema
    .createTable('requests')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id'))
    .addColumn('project_id', 'bigint', (c) => c.references('projects.id'))
    .addColumn('channel', 'text', (c) => c.notNull().check(inList('channel', ['portal', 'api'])))
    .addColumn('requester_id', 'text', (c) => c.notNull())
    .addColumn('requester_name', 'text')
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('state', 'text', (c) => c.notNull())
    .addColumn('data', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('legacy_portal_number', 'integer', (c) => c.unique())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();

  // Something delegated to ronin, with the person in charge of it (§5) and
  // the agent it started with: everything that runs on it uses that agent
  // until its responsible moves it to one of the workspace's (§4).
  await db.schema
    .createTable('works')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id'))
    .addColumn('project_id', 'bigint', (c) => c.references('projects.id'))
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('origin', 'text', (c) => c.notNull().check(inList('origin', WORK_ORIGINS)))
    .addColumn('request_id', 'bigint', (c) => c.references('requests.id'))
    .addColumn('state', 'text', (c) => c.notNull().check(inList('state', WORK_STATES)))
    .addColumn('responsible_user_id', 'bigint', (c) => c.references('users.id'))
    .addColumn('agent_connection_id', 'bigint', (c) => c.references('connections.id'))
    .addColumn('options', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('runner_id', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('closed_at', 'timestamptz')
    .addCheckConstraint('works_request', sql`(origin = 'request') = (request_id is not null)`)
    .execute();
  await db.schema.createIndex('works_open').on('works').columns(['workspace_id', 'state']).where(sql.ref('closed_at'), 'is', null).execute();

  // A PR, or what the code integration calls one. Its checks and reviews
  // are read from there, not kept here (§6).
  await db.schema
    .createTable('changes')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('project_id', 'bigint', (c) => c.notNull().references('projects.id'))
    .addColumn('work_id', 'bigint', (c) => c.references('works.id'))
    .addColumn('branch', 'text', (c) => c.notNull())
    .addColumn('state', 'text', (c) => c.notNull().check(inList('state', CHANGE_STATES)))
    .addColumn('head_sha', 'text')
    .addColumn('auto_merge', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex('changes_work').on('changes').column('work_id').execute();

  // A part of a work (today, a slice of the checklist), in its order.
  await db.schema
    .createTable('tasks')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('work_id', 'bigint', (c) => c.notNull().references('works.id').onDelete('cascade'))
    .addColumn('position', 'integer', (c) => c.notNull())
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('state', 'text', (c) => c.notNull().check(inList('state', TASK_STATES)))
    .addColumn('change_id', 'bigint', (c) => c.references('changes.id'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('tasks_position', ['work_id', 'position'])
    .execute();

  // What an integration calls one of ronin's things: `jira:APP-482` through
  // a given connection. `kind` is the integration's own (issue,
  // pull_request, comment), so an issue and a PR with the same number
  // don't collide. A comment ronin wrote is its own because it's here
  // (§5), never because of its author.
  await db.schema
    .createTable('external_refs')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('entity_type', 'text', (c) => c.notNull().check(inList('entity_type', ENTITIES)))
    .addColumn('entity_id', 'bigint', (c) => c.notNull())
    .addColumn('connection_id', 'bigint', (c) => c.notNull().references('connections.id'))
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('external_id', 'text', (c) => c.notNull())
    .addColumn('url', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('external_refs_external', ['connection_id', 'kind', 'external_id'])
    .execute();
  await db.schema.createIndex('external_refs_entity').on('external_refs').columns(['entity_type', 'entity_id']).execute();

  // Why a work or a change waits for a person, and what unblocks it: the
  // only place that says something is blocked (a work has no `blocked`
  // state). Open while resolved_at is null; one open block per thing and
  // reason, and several reasons at once are several blocks.
  await db.schema
    .createTable('blocks')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('entity_type', 'text', (c) => c.notNull().check(inList('entity_type', ['work', 'change'])))
    .addColumn('entity_id', 'bigint', (c) => c.notNull())
    .addColumn('reason', 'text', (c) => c.notNull())
    .addColumn('detail', 'text')
    .addColumn('unblock', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('resolved_at', 'timestamptz')
    .addColumn('resolved_by_user_id', 'bigint', (c) => c.references('users.id'))
    .execute();
  await sql`create unique index blocks_open on blocks (entity_type, entity_id, reason) where resolved_at is null`.execute(db);

  // What happened (§7): every state change the core makes, every event that
  // comes in (written before it's applied; `dedupe_key` makes applying it
  // twice a no-op) and every write that went out, with on whose behalf and
  // as which actor.
  await db.schema
    .createTable('events')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('source', 'text', (c) => c.notNull())
    .addColumn('connection_id', 'bigint', (c) => c.references('connections.id'))
    .addColumn('entity_type', 'text')
    .addColumn('entity_id', 'bigint')
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('payload', 'jsonb', (c) => c.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('on_behalf_of_user_id', 'bigint', (c) => c.references('users.id'))
    .addColumn('acting_as', 'text', (c) => c.check(inList('acting_as', ACTOR_PROFILES)))
    .addColumn('dedupe_key', 'text', (c) => c.unique())
    .execute();
  await db.schema.createIndex('events_entity').on('events').columns(['entity_type', 'entity_id', 'at']).execute();

  // The writes waiting to go out (§7): noted in the same transaction as the
  // state change, sent by another process, retried with the same key.
  await db.schema
    .createTable('outbox')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('connection_id', 'bigint', (c) => c.notNull().references('connections.id'))
    .addColumn('operation', 'text', (c) => c.notNull())
    .addColumn('payload', 'jsonb', (c) => c.notNull())
    .addColumn('idempotency_key', 'text', (c) => c.notNull().unique())
    .addColumn('on_behalf_of_user_id', 'bigint', (c) => c.references('users.id'))
    .addColumn('acting_as', 'text', (c) => c.notNull().check(inList('acting_as', ACTOR_PROFILES)))
    .addColumn('state', 'text', (c) => c.notNull().defaultTo('pending').check(inList('state', OUTBOX_STATES)))
    .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('next_attempt_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('last_error', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('done_at', 'timestamptz')
    .execute();
  await sql`create index outbox_due on outbox (next_attempt_at) where state in ('pending', 'sending')`.execute(db);

  // Where each read left off, per connection and project ('' for the whole
  // connection): the reconciliation asks only for what changed since.
  await db.schema
    .createTable('sync_cursors')
    .addColumn('connection_id', 'bigint', (c) => c.notNull().references('connections.id').onDelete('cascade'))
    .addColumn('scope', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('cursor', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('sync_cursors_pk', ['connection_id', 'scope'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of [
    'sync_cursors',
    'outbox',
    'events',
    'blocks',
    'external_refs',
    'tasks',
    'changes',
    'works',
    'requests',
    'tracker_items',
    'projects',
    'agent_grants',
    'workspace_agents',
    'workspace_members',
    'workspaces',
    'connections',
    'identity_accounts',
    'users',
  ]) {
    await db.schema.dropTable(table).execute();
  }
}

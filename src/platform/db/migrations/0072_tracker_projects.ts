import { sql, type Kysely } from 'kysely';

// What groups issues in a tracker (#954): a JIRA epic, a Linear project, a
// GitHub milestone or parent issue, as ronin's one type, a project. Each is
// read from its tracker with its issues (`children`, contract/projects.ts),
// again on every tick while someone needs it, and shown in `repo`.
//
// `work_project_checks`: when ronin last asked the tracker which project one
// of its works is in, so a work delegated brings its project once.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('tracker_projects')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('connection_id', 'bigint', (c) => c.notNull().references('connections.id').onDelete('cascade'))
    .addColumn('external_id', 'text', (c) => c.notNull())
    // epic, project, milestone or parent: what the tracker calls it.
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('key', 'text')
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('body', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('url', 'text', (c) => c.notNull())
    .addColumn('state_name', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('open', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('children', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('read_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    // When someone last opened its page: it's read on the ticks of the day after.
    .addColumn('opened_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('tracker_projects_external', ['connection_id', 'external_id'])
    .execute();
  await db.schema.createIndex('tracker_projects_repo').on('tracker_projects').column('repo').execute();

  await db.schema
    .createTable('work_project_checks')
    .addColumn('work_id', 'bigint', (c) => c.primaryKey().references('works.id').onDelete('cascade'))
    .addColumn('checked_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('work_project_checks').execute();
  await db.schema.dropTable('tracker_projects').execute();
}

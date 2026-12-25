import { sql, type Kysely } from 'kysely';

// Several issues of an epic delegated together (#1146), and what each one
// waits for before it starts. A group is worked out as a whole by one agent:
// while it's `reading`, or if that `failed`, none of its issues starts. A
// `preview` is the same reading asked before delegating: it holds nothing
// until it's the one delegated. The issues go by their id in the tracker,
// not by ronin's work: the group is there before the works are.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('work_groups')
    .addColumn('id', 'serial', (c) => c.primaryKey())
    .addColumn('tracker_project_id', 'bigint', (c) => c.notNull().references('tracker_projects.id').onDelete('cascade'))
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('asked_by', 'text', (c) => c.notNull())
    // What the person said of the order, in their words.
    .addColumn('said', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('state', 'text', (c) => c.notNull().check(sql`state in ('reading', 'ready', 'failed')`))
    .addColumn('preview', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('error', 'text')
    .addColumn('worker', 'jsonb')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex('work_groups_project').on('work_groups').column('tracker_project_id').execute();

  await db.schema
    .createTable('work_group_items')
    .addColumn('group_id', 'integer', (c) => c.notNull().references('work_groups.id').onDelete('cascade'))
    .addColumn('connection_id', 'bigint', (c) => c.notNull())
    .addColumn('external_id', 'text', (c) => c.notNull())
    .addColumn('key', 'text', (c) => c.notNull())
    .addPrimaryKeyConstraint('work_group_items_pk', ['group_id', 'external_id'])
    .execute();
  await db.schema.createIndex('work_group_items_issue').on('work_group_items').columns(['connection_id', 'external_id']).execute();

  // One issue of a group that doesn't start before another of the project is
  // done. `source`: its tracker, the person who delegated, or the reading;
  // `against`: what the reading found against what the person said.
  await db.schema
    .createTable('work_waits')
    .addColumn('group_id', 'integer', (c) => c.notNull())
    .addColumn('external_id', 'text', (c) => c.notNull())
    .addColumn('needs_external_id', 'text', (c) => c.notNull())
    .addColumn('needs_key', 'text', (c) => c.notNull())
    .addColumn('why', 'text', (c) => c.notNull())
    .addColumn('source', 'text', (c) => c.notNull().check(sql`source in ('tracker', 'read', 'person')`))
    .addColumn('against', 'text')
    // Someone started it without waiting.
    .addColumn('skipped_at', 'timestamptz')
    .addColumn('skipped_by', 'text')
    .addPrimaryKeyConstraint('work_waits_pk', ['group_id', 'external_id', 'needs_external_id'])
    .addForeignKeyConstraint('work_waits_item', ['group_id', 'external_id'], 'work_group_items', ['group_id', 'external_id'], (c) => c.onDelete('cascade'))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('work_waits').execute();
  await db.schema.dropTable('work_group_items').execute();
  await db.schema.dropTable('work_groups').execute();
}

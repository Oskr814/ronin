import { sql, type Kysely } from 'kysely';

// What the model lacked for the dashboard to read from it (#1293, step 1):
// - The project of each work and each part (`tracker_projects`): until now
//   it was worked out from the children each project was last read with.
// - A pull request's title and author, as its integration gives them.
//
// The projects already known say which works and parts are theirs. A work
// without one is asked about on the tick (discoverProjects), and the title
// and author of an open pull request come with its next read.
export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of ['works', 'tasks'] as const) {
    await db.schema
      .alterTable(table)
      .addColumn('tracker_project_id', 'bigint', (c) => c.references('tracker_projects.id').onDelete('set null'))
      .execute();
    await db.schema.createIndex(`${table}_tracker_project`).on(table).column('tracker_project_id').execute();
  }
  await db.schema.alterTable('changes').addColumn('title', 'text').addColumn('author', 'text').execute();

  // In two (a parent issue and a milestone), the first one known.
  for (const [table, entity] of [
    ['works', 'work'],
    ['tasks', 'task'],
  ] as const) {
    await sql`
      update ${sql.table(table)} as t set tracker_project_id = found.project
      from (
        select er.entity_id, min(p.id) as project
        from tracker_projects p
        cross join lateral jsonb_array_elements(p.children) c
        join external_refs er on er.connection_id = p.connection_id and er.entity_type = ${entity} and er.kind = 'work'
          and er.external_id in (c->'ref'->>'id', c->>'key')
        group by er.entity_id
      ) found
      where found.entity_id = t.id`.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('changes').dropColumn('author').dropColumn('title').execute();
  await db.schema.alterTable('tasks').dropColumn('tracker_project_id').execute();
  await db.schema.alterTable('works').dropColumn('tracker_project_id').execute();
}

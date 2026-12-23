import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { StoredProject } from './store.js';

// Which project of a tracker each work and each part is in (#1293), kept in
// the model: `tracker_project_id`, of `works` and `tasks`.

const LINKED = [
  { table: 'works', entity: 'work' },
  { table: 'tasks', entity: 'task' },
] as const;

// The works and parts whose issue is one of the project's children. One in
// another project moves only when that one doesn't have its issue among its
// children: in GitHub an issue can be in a parent issue and in a milestone,
// and each read would take it from the other. One missing from the children
// stays: trackers give only the first ones (100 in JIRA and GitHub).
export async function linkChildren(db: Db, project: Pick<StoredProject, 'id' | 'connectionId' | 'children'>): Promise<void> {
  const ids = [...new Set(project.children.flatMap((c) => [c.ref.id, c.key]))];
  if (!ids.length) return;

  for (const { table, entity } of LINKED) {
    await sql`
      update ${sql.table(table)} as t set tracker_project_id = ${project.id}
      from external_refs er
      where er.entity_id = t.id and er.entity_type = ${entity} and er.kind = 'work'
        and er.connection_id = ${project.connectionId} and er.external_id = any(${ids}::text[])
        and t.tracker_project_id is distinct from ${project.id}
        and not exists (
          select 1 from tracker_projects other cross join lateral jsonb_array_elements(other.children) c
          where other.id = t.tracker_project_id and er.external_id in (c->'ref'->>'id', c->>'key'))`.execute(db);
  }
}

// The project its tracker says a work is in; null, in none.
export async function placeWork(db: Db, workId: string, projectId: string | null): Promise<void> {
  await db.updateTable('works').set({ tracker_project_id: projectId }).where('id', '=', workId).execute();
}

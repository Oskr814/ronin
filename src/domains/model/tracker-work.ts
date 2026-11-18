import type { Db } from '@platform/db/db.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { recordEvent } from '@domains/work/events.js';

// A work for an issue of another tracker (#501, B6d): the dashboard
// delegates one of a Linear team's issues, choosing its repo, and the work
// is made right there, without a mirror on GitHub. Its key, title and
// description are the tracker's; its issue's ref ties it to it. The import
// never brings these: it reads GitHub.
//
// Returns the work's id. An issue the model already has keeps its work
// (and its repo).
export async function adoptTrackerWork(db: Db, repo: string, ext: ExternalWork, by: string | null): Promise<{ id: string; created: boolean }> {
  return db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom('external_refs')
      .select('entity_id')
      .where('entity_type', '=', 'work')
      .where('kind', '=', 'work')
      .where('connection_id', '=', ext.ref.connectionId)
      .where('external_id', '=', ext.ref.id)
      .executeTakeFirst();
    if (existing) return { id: existing.entity_id, created: false };

    const project = await trx
      .selectFrom('projects')
      .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
      .select(['projects.id', 'projects.workspace_id', 'workspaces.default_agent_connection_id'])
      .where('projects.repo', '=', repo)
      .executeTakeFirst();
    if (!project) throw new Error(`${repo} no tiene un proyecto en el modelo todavía: ronin lo arma al importar`);

    const { id } = await trx
      .insertInto('works')
      .values({
        workspace_id: project.workspace_id,
        project_id: project.id,
        agent_connection_id: project.default_agent_connection_id,
        key: ext.key,
        title: ext.title,
        body: ext.body,
        origin: 'assigned',
        state: 'new',
        options: '{}',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: id, connection_id: ext.ref.connectionId, kind: 'work', external_id: ext.ref.id, url: ext.url })
      .execute();
    await recordEvent(
      trx,
      { source: 'dashboard', connectionId: ext.ref.connectionId },
      { entity: { type: 'work', id }, kind: 'work.adopted', payload: { ref: ext.key, repo, by } },
    );

    return { id, created: true };
  });
}

import { Hono } from 'hono';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { onError } from '@platform/http/middleware.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { sees } from '@domains/access/access.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { projectById, touchOpened } from '@domains/model/projects/store.js';
import { readProject, type ResolveIssues } from '@domains/model/projects/sync.js';
import { reconcileMs } from '@apps/api/dashboard/items/reconcile.js';
import { projectViews } from './view.js';

// A project's page (#954), under /api/projects:
//   GET /api/projects/:n   the project, with its issues and its description,
//                          read again from its tracker when the periodic queries saw
//                          something change (#1293), or every now and then

export const resolveIssues: ResolveIssues = (connectionId) => connectionRegistry().resolve(connectionId, 'issues');

export function projectsRoutes() {
  return new Hono<DashboardEnv>().onError(onError).get('/:n', async (c) => {
    const db = getDb();
    const had = await projectById(db, c.req.param('n'));
    if (!had || !sees(c.env.access, had.repo)) return c.json({ error: 'No existe ese proyecto.' }, 404);

    const stale = had.stale || Date.now() - had.readAt.getTime() > reconcileMs();
    const project = stale
      ? await readProject(db, resolveIssues, had).catch((error: unknown) => {
          log.error(`tablero: no se pudo leer ${had.key ?? had.title} de su tracker; se muestra lo último leído`, error);
          return had;
        })
      : had;
    if (!project) return c.json({ error: 'Ese proyecto ya no está en su tracker.' }, 404);
    await touchOpened(db, project.id);
    const followed = Boolean(
      await db.selectFrom('follows').select('item').where('login', '=', c.env.session.login).where('item', '=', `project:${project.id}`).executeTakeFirst(),
    );
    const [view] = await projectViews(db, [{ ...project, followed }]);
    if (!view) return c.json({ error: 'No existe ese proyecto.' }, 404);

    return c.json({ project: { ...view, body: project.body } }, 200);
  });
}

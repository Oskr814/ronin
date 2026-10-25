import { Hono } from 'hono';
import type { NodeEnv } from '@platform/http/middleware.js';
import { updateFor, updatesFor } from '../updates/view.js';
import { markUpdatesSeen } from './accounts.js';
import { grantedApps } from './apps.js';
import { portalUser, type PortalConfig, type PortalDeps } from './http.js';

// Novedades (#462), behind the person's session — routes.ts mounts them
// under /api/portal/updates:
//   GET /                       the updates that are live, of the apps they can see, newest first
//   GET /<owner>/<repo>/<tag>   one, with the part of each of their apps
//   POST /seen                  they opened Novedades: none is new anymore
export function updateRoutes(config: PortalConfig, deps: PortalDeps) {
  const seen = async (c: { env: NodeEnv['Bindings'] }) => {
    const user = await portalUser(c.env.incoming, config);
    return user ? { user, apps: grantedApps(user.grants, await deps.entries()) } : null;
  };
  return new Hono<NodeEnv>()
    .get('/', async (c) => {
      const who = await seen(c);
      if (!who) return c.json({ error: 'sin sesión' }, 401);
      return c.json(await updatesFor(who.user, who.apps), 200);
    })
    .post('/seen', async (c) => {
      const who = await seen(c);
      if (!who) return c.json({ error: 'sin sesión' }, 401);
      await markUpdatesSeen(who.user.id);
      return c.json({ updates: 0 }, 200);
    })
    .get('/:owner/:repo/:tag', async (c) => {
      const who = await seen(c);
      if (!who) return c.json({ error: 'sin sesión' }, 401);
      const update = await updateFor(who.user, who.apps, `${c.req.param('owner')}/${c.req.param('repo')}`, c.req.param('tag'));
      // Another app's, or one that isn't live: as good as missing.
      if (!update) return c.json({ error: 'no existe' }, 404);
      return c.json(update, 200);
    });
}

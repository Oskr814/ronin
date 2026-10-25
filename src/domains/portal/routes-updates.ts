import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Hono } from 'hono';
import type { NodeEnv } from '@platform/http/middleware.js';
import { IMAGE_TYPES } from '../updates/media.js';
import { getUpdate, updateMediaDir } from '../updates/store.js';
import { updateFor, updatesFor } from '../updates/view.js';
import { markUpdatesSeen } from './accounts.js';
import { grantedApps, portalApps } from './apps.js';
import { portalUser, type PortalConfig, type PortalDeps } from './http.js';

// Novedades (#462), behind the person's session — routes.ts mounts them
// under /api/portal/updates:
//   GET  /                                  the updates that are live, of the apps they can see, newest first
//   GET  /<owner>/<repo>/<tag>              one, whole
//   GET  /<owner>/<repo>/<tag>/images/<f>   one of its screenshots
//   POST /seen                              they opened Novedades: none is new anymore
export function updateRoutes(config: PortalConfig, deps: PortalDeps) {
  const seen = async (c: { env: NodeEnv['Bindings'] }) => {
    const user = await portalUser(c.env.incoming, config);
    if (!user) return null;
    const all = portalApps(await deps.entries());
    return { user, apps: grantedApps(user.grants, await deps.entries()), all };
  };
  return new Hono<NodeEnv>()
    .get('/', async (c) => {
      const who = await seen(c);
      if (!who) return c.json({ error: 'sin sesión' }, 401);
      return c.json(await updatesFor(who.user, who.apps, who.all), 200);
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
      const update = await updateFor(who.user, who.apps, `${c.req.param('owner')}/${c.req.param('repo')}`, c.req.param('tag'), who.all);
      // Of none of their apps, or not live: as good as missing.
      if (!update) return c.json({ error: 'no existe' }, 404);
      return c.json(update, 200);
    })
    .get('/:owner/:repo/:tag/images/:file', async (c) => {
      const who = await seen(c);
      if (!who) return c.json({ error: 'sin sesión' }, 401);
      const repo = `${c.req.param('owner')}/${c.req.param('repo')}`;
      const tag = c.req.param('tag');
      const file = c.req.param('file');
      // Only an image of an update they can see, by the name it was saved with.
      const entry = await getUpdate(repo, tag);
      const known = entry?.items.some((i) => (i.images ?? []).includes(file));
      const type = IMAGE_TYPES[extname(file).slice(1)];
      if (!known || !type || !(await updateFor(who.user, who.apps, repo, tag, who.all))) return c.json({ error: 'no existe' }, 404);
      const body = await readFile(join(updateMediaDir(repo, tag), file)).catch(() => null);
      if (!body) return c.json({ error: 'no existe' }, 404);
      return c.body(body, 200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400' });
    });
}

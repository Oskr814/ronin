import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Hono } from 'hono';
import type { NodeEnv } from '@platform/http/middleware.js';
import { IMAGE_TYPES } from '../deploys/novedades/media.js';
import { getUpdate, updateMediaDir } from '../deploys/novedades/store.js';
import { canSeeRelease, changesFor } from '../deploys/novedades/view.js';
import { markUpdatesSeen } from '@domains/access/accounts.js';
import { grantedApps, portalApps } from './apps.js';
import { portalUser } from './http.js';
import type { PortalConfig, PortalDeps } from './types.js';

// Novedades (#462), behind the person's session — routes.ts mounts them
// under /api/portal/updates:
//   GET  /                                  the changes that went live lately, newest first, and when they last looked
//   GET  /<owner>/<repo>/<tag>/images/<f>   a change's screenshot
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
      // When they last opened it, from before this visit: where what's new to them ends.
      const seenAt = who.user.updatesSeenAt ?? who.user.createdAt;
      return c.json({ changes: await changesFor(who.user, who.apps, who.all), seenAt }, 200);
    })
    .post('/seen', async (c) => {
      const who = await seen(c);
      if (!who) return c.json({ error: 'sin sesión' }, 401);
      await markUpdatesSeen(who.user.id);
      return c.json({ updates: 0 }, 200);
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
      if (!known || !type || !(await canSeeRelease(who.user, who.apps, repo, tag))) return c.json({ error: 'no existe' }, 404);
      const body = await readFile(join(updateMediaDir(repo, tag), file)).catch(() => null);
      if (!body) return c.json({ error: 'no existe' }, 404);
      return c.body(body, 200, { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400' });
    });
}

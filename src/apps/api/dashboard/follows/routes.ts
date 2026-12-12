import { Hono } from 'hono';
import { z } from 'zod';
import { getDb } from '@platform/db/db.js';
import { body, onError, onlyJson } from '@platform/http/middleware.js';
import { sees } from '@domains/access/access.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { follow, FOLLOW_KINDS, listFollows, unfollow } from './store.js';

// What the session's person follows, under /api/follows:
//   GET    /api/follows                         their list, of the repos they see
//   PUT    /api/follows  { item, kind, repo, title }  follows it
//   DELETE /api/follows/:item                   stops following it (its id, URL-encoded)

const followBody = z.object({
  item: z.string({ error: 'Falta qué seguir.' }).min(1, 'Falta qué seguir.').max(300),
  kind: z.enum(FOLLOW_KINDS, { error: 'Solo se sigue un issue, un cambio, un pedido o un proyecto.' }),
  repo: z.string({ error: 'Falta el repositorio.' }).min(1, 'Falta el repositorio.').max(200),
  title: z.string().max(500).default(''),
});

export function followsRoutes() {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/', async (c) => {
      const access = c.env.access;
      const follows = (await listFollows(getDb(), c.env.session.login)).filter((f) => sees(access, f.repo));

      return c.json({ follows }, 200);
    })
    .put('/', onlyJson, body(followBody), async (c) => {
      const entry = c.req.valid('json');
      if (!sees(c.env.access, entry.repo)) return c.json({ error: 'No tienes acceso a ese repositorio.' }, 403);

      await follow(getDb(), c.env.session.login, entry);

      return c.json({ ok: true as const }, 200);
    })
    .delete('/:item', async (c) => {
      await unfollow(getDb(), c.env.session.login, c.req.param('item'));

      return c.json({ ok: true as const }, 200);
    });
}

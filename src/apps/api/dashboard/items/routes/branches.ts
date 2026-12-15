import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { onError } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal, visibleRepos } from '@domains/access/visible.js';
import { repoBranches } from '../actions/branches.js';
import { itemContext } from '../service.js';
import { NO_ITEM } from './shared.js';

// The branches of the item's repo, or of the one picked among its
// workspace's (#699), that Delegar a ronin offers as its base (#1040).
export function branchesRoutes() {
  return new Hono<DashboardEnv>().onError(onError).get('/:id/branches', zValidator('query', z.object({ repo: z.string().max(200).optional() })), async (c) => {
    const ctx = await itemContext(c.env.access, c.req.param('id'));
    if (!ctx) return c.json(NO_ITEM, 404);
    const repo = c.req.valid('query').repo ?? ctx.entry.productRepo;
    const allowed = repo === ctx.entry.productRepo || (ctx.ref.kind === 'work' && ctx.ref.pending?.repos.includes(repo));
    const entry = allowed ? (await visibleRepos(c.env.access)).find((r) => r.productRepo === repo) : undefined;
    if (!entry) return c.json({ error: `${repo} no es un repositorio de ese workspace.` }, 400);
    const refused = refusal(c, c.env.access, repo, 'acciones');
    if (refused) return refused;

    return c.json(await repoBranches(entry), 200);
  });
}

import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { onError } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal, visibleRepos } from '@domains/access/visible.js';
import { runChoicesOf } from '@domains/workspaces/run-choices.js';
import { repoBranches } from '../actions/branches.js';
import { itemContext } from '../service.js';
import { NO_ITEM } from './shared.js';

const query = zValidator('query', z.object({ repo: z.string().max(200).optional() }));
// `q`: what's searched among the branches; without it, only the main one.
const search = zValidator('query', z.object({ repo: z.string().max(200).optional(), q: z.string().max(200).optional() }));

// What Delegar a ronin offers, of the item's repo or of the one picked
// among its workspace's (#699): the branches to start from (#1040), and
// the agents and models to run with (#1137).
export function branchesRoutes() {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/:id/branches', search, async (c) => {
      const entry = await entryOf(c, c.req.param('id'), c.req.valid('query').repo);
      if (entry instanceof Response) return entry;

      return c.json(await repoBranches(entry, c.req.valid('query').q), 200);
    })
    .get('/:id/run-choices', query, async (c) => {
      const entry = await entryOf(c, c.req.param('id'), c.req.valid('query').repo);
      if (entry instanceof Response) return entry;

      return c.json(await runChoicesOf(entry.productRepo), 200);
    });
}

async function entryOf(c: Context<DashboardEnv>, id: string, asked: string | undefined) {
  const ctx = await itemContext(c.env.access, id);
  if (!ctx) return c.json(NO_ITEM, 404);

  const repo = asked ?? ctx.entry.productRepo;
  const allowed = repo === ctx.entry.productRepo || (ctx.ref.kind === 'work' && ctx.ref.pending?.repos.includes(repo));
  const entry = allowed ? (await visibleRepos(c.env.access)).find((r) => r.productRepo === repo) : undefined;
  if (!entry) return c.json({ error: `${repo} no es un repositorio de ese workspace.` }, 400);

  return refusal(c, c.env.access, repo, 'acciones') ?? entry;
}

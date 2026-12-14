import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { onError } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { CommitGone, commitFiles, commitsOf, UNSENT } from '../commits.js';
import { prOfItem } from '../service.js';
import { NO_PR } from './shared.js';

const REF = new RegExp(`^(?:[0-9a-f]{40}|${UNSENT}|[0-9a-f]{40}\\.\\.[0-9a-f]{40})$`);

// A PR's commits in Archivos (#946): the PR's and the ones not sent yet,
// and what one of them changed.
export function commitsRoutes() {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .get('/:id/commits', async (c) => {
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);

        return c.json(await commitsOf(ctx.entry, ctx.prNumber), 200);
      })
      // ?ref=<sha>|unsent|<sha>..<sha>: the query typed, for the client; checked below.
      .get('/:id/commits/files', zValidator('query', z.object({ ref: z.string().optional() })), async (c) => {
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);

        const ref = c.req.valid('query').ref ?? '';
        if (!REF.test(ref)) return c.json({ error: 'falta el commit' }, 400);

        try {
          return c.json({ files: await commitFiles(ctx.entry, ctx.prNumber, ref) }, 200);
        } catch (error) {
          if (error instanceof CommitGone) return c.json({ error: error.message }, 404);
          throw error;
        }
      })
  );
}

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { onError } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { claimPr, confirmImport, reviewImport } from './service.js';

// Importing from the tracker (#1292), under /api/imports:
//   GET  /api/imports?item=<id>&prs=1   what it would bring, to review it
//   POST /api/imports                   the import, as the person confirmed it
//   POST /api/imports/claim             a pull request of several issues is this one's

const item = z.string().min(1).max(300);
const repo = z.string().min(1).max(200);
const number = z.number().int().positive();
// A project of a thousand issues, each with its pull requests.
const MAX_BODY = 1024 * 1024;

const review = zValidator('query', z.object({ item, prs: z.enum(['0', '1']) }));
const confirmed = zValidator(
  'json',
  z.object({ item, prs: z.boolean(), issues: z.array(z.object({ id: z.string().min(1).max(200), repo, prs: z.array(number).max(200) })).max(5000) }),
);
const claimed = zValidator('json', z.object({ item, repo, pr: number }));

const personOf = (c: Context<DashboardEnv>) => ({ access: c.env.access, login: c.env.session.login });

export function importsRoutes() {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/', review, async (c) => {
      const asked = c.req.valid('query');

      return c.json(await reviewImport(c.env.access, asked.item, asked.prs === '1'), 200);
    })
    .post('/', bodyLimit({ maxSize: MAX_BODY }), confirmed, async (c) => c.json(await confirmImport(personOf(c), c.req.valid('json')), 200))
    .post('/claim', claimed, async (c) => {
      await claimPr(personOf(c), c.req.valid('json'));

      return c.json({ ok: true }, 200);
    });
}

import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { getDb } from '@platform/db/db.js';
import { anyObject, body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { fileContent, personFiles } from '../files.js';
import { pendingView } from '../files-view.js';
import { filesContext } from '../service.js';
import { filesActionFor } from '../service/acts.js';
import { runFilesOf } from '../run-files.js';
import { MAX_BODY, NO_ITEM, NO_PR } from './shared.js';
import type { Wake } from '../types.js';
import { visitFiles } from '../visits.js';

// A PR's changed files and review threads, as "Files changed" (#111), and
// what's done on them as the person.
export function filesRoutes({ wake }: { wake?: Wake } = {}) {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .get('/:id/files', async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        return ctx ? c.json({ pr: ctx.prNumber, ...ctx.files }, 200) : c.json(NO_PR, 404);
      })
      // What its run going on has changed so far (#1345): `seen`, the version the page has.
      .get('/:id/run-files', zValidator('query', z.object({ seen: z.string().max(64).optional() })), async (c) => {
        const view = await runFilesOf(c.env.access, c.req.param('id'), c.req.valid('query').seen);

        return view ? c.json(view, 200) : c.json(NO_ITEM, 404);
      })
      // Only a file the PR changes, so the endpoint can't read just anything from the repo.
      // The query typed, for the client: the path is checked below.
      .get('/:id/files/content', zValidator('query', z.object({ path: z.string().optional() })), async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const path = c.req.valid('query').path ?? '';
        const file = ctx.files.files.find((f) => f.path === path);
        if (!file || file.status === 'removed' || !ctx.files.headSha) return c.json({ error: 'el pull request no cambia ese archivo' }, 404);
        try {
          const text = await fileContent(ctx.entry, ctx.files.headSha, path);
          if (text === null) return c.json({ error: 'el archivo es demasiado grande para mostrarlo entero' }, 413);
          return c.json({ sha: ctx.files.headSha, text }, 200);
        } catch (error) {
          return c.json({ error: `No se pudo leer el archivo: ${(error as Error).message.split('\n')[0]}` }, 502);
        }
      })
      // Each person's own: read as them, cached per person (files.ts).
      .get('/:id/files/mine', async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const { viewed, review } = await personFiles(c.env.session.login, ctx.entry.productRepo, ctx.prNumber);
        return c.json({ viewed, review: pendingView(review) }, 200);
      })
      // The head the person sees now in Archivos (#955): what changed since
      // their last visit goes back to not viewed, and where that visit was.
      .post(
        '/:id/files/visit',
        onlyJson,
        jsonBody(1024, 'falta el commit'),
        body(z.object({ headSha: z.string().regex(/^[0-9a-f]{40}$/, 'falta el commit') })),
        async (c) => {
          const ctx = await filesContext(c.env.access, c.req.param('id'));
          if (!ctx) return c.json(NO_PR, 404);

          return c.json(await visitFiles(getDb(), ctx.entry, ctx.prNumber, c.env.session.login, c.req.valid('json').headSha), 200);
        },
      )

      // { action: comment | reply | resolve | viewed | pending-… | submit, … }
      .post('/:id/files/actions', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const person = { session: c.env.session, access: c.env.access };

        return c.json(await filesActionFor(person, c.req.param('id'), c.req.valid('json'), wake), 200);
      })
  );
}

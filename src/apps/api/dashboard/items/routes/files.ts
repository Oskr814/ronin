import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { anyObject, body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { expirePersonFiles, fileContent, knownPending, personFiles } from '../files.js';
import { runFilesAction } from '../files-actions.js';
import { pendingView } from '../files-view.js';
import { expireItem } from '../freshness.js';
import { expireGithub } from '../github.js';
import { isSpecPr, type DecideId } from '../actions/decide.js';
import { filesContext, itemContext, mustOffer, type Viewer } from '../service.js';
import { MAX_BODY, NO_PR } from './shared.js';
import type { Wake } from '../types.js';
import { visitFiles } from '../visits.js';

// The verdicts of a review that the item's list offers (#1081).
const VERDICTS = new Map<unknown, DecideId>([
  ['APPROVE', 'approve'],
  ['REQUEST_CHANGES', 'request-changes'],
]);

// What the list doesn't offer them isn't sent. The review panel of Archivos
// also reviews a draft, and finishes a review begun on a spec: neither is in
// the list, and the integration's rules decide.
async function mustOfferReview(viewer: Viewer, id: string, verdict: DecideId): Promise<void> {
  const ctx = await itemContext(viewer.access, id);
  const pr = ctx?.detail.pr;
  if (!ctx || !pr || (pr.state === 'OPEN' && (pr.isDraft || isSpecPr(pr)))) return;

  await mustOffer(ctx, viewer, verdict);
}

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
        const given = c.req.valid('json');
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        // Marking a file as looked at is only the person's own.
        if (given.action !== 'viewed') {
          const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
          if (refused) return refused;
        }

        const verdict = given.action === 'submit' ? VERDICTS.get(given.event) : undefined;
        if (verdict) await mustOfferReview({ login: c.env.session.login, access: c.env.access }, c.req.param('id'), verdict);

        const done = await runFilesAction(
          ctx.entry,
          ctx.prNumber,
          ctx.files,
          c.env.session,
          given,
          config.githubLogin,
          await knownPending(c.env.session, ctx.entry.productRepo, ctx.prNumber),
          wake,
        );
        // Whatever it was, it may be in the person's own: a viewed mark, their pending review.
        expirePersonFiles(c.env.session.login, ctx.entry.productRepo, ctx.prNumber);
        // A viewed mark and a pending review are only the person's; the rest changes what everyone reads.
        if (!(given.action === 'viewed' || given.review || String(given.action).startsWith('pending-'))) expireItem(ctx.entry.productRepo, [ctx.prNumber]);
        // An approval or a request for changes is on the PR's chips.
        if (given.action === 'submit') expireGithub(ctx.entry.productRepo);
        return c.json(done, 200);
      })
  );
}

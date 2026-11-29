import { Hono } from 'hono';
import { getDb } from '@platform/db/db.js';
import { anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/http.js';
import { refusal } from '@domains/access/visible.js';
import { expireExploration } from '@domains/explorations/review.js';
import { runApprove, runFindingCardAction, runFindingDecision, runGeneralComment } from '@domains/explorations/review-actions.js';
import type { Wake } from '../decision.js';
import { expireItem } from '../freshness.js';
import { exploration, explorationContext, explorationPedidos } from '../service.js';
import { MAX_BODY, NO_EXPLORATION } from './shared.js';

// An exploration PR's findings and their threads, to review them (#93), and
// what's done on them as the person. `wake`: starts the PR's pass now.
export function itemExplorationRoutes({ wake }: { wake?: Wake } = {}) {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .get('/:id/exploration', async (c) => {
        const found = await exploration(c.env.access, c.req.param('id'));
        return found ? c.json(found, 200) : c.json(NO_EXPLORATION, 404);
      })

      // decision { ficha, decision: aprobar | rechazar | null, text? } on a finding (#446)
      .post('/:id/exploration/decision', onlyJson, jsonBody(MAX_BODY, 'falta la decisión'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const db = getDb();
        if (!db) return c.json({ error: 'sin base de datos: las decisiones van como comentarios' }, 404);
        const ctx = await explorationContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_EXPLORATION, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        return c.json(await runFindingDecision(db, ctx.entry, ctx.pr, ctx.review, c.env.session, given), 200);
      })
      // actions { action, ficha, text, redo? } on a finding, general { text }, approve { text? }
      .post('/:id/exploration/:what{actions|general|approve}', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await explorationContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_EXPLORATION, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        const what = c.req.param('what');
        // Straight to ronin (#446), with a database and a way to wake the PR's pass.
        const db = getDb();
        const ask = db && wake ? { db, wake } : undefined;
        const done =
          what === 'approve'
            ? await runApprove(
                ctx.entry,
                ctx.pr,
                ctx.review,
                c.env.session,
                given,
                undefined,
                db ? await explorationPedidos(db, ctx.entry.productRepo, ctx.pr.number) : [],
              )
            : what === 'general'
              ? await runGeneralComment(ctx.entry, ctx.pr, c.env.session, given, undefined, ask)
              : await runFindingCardAction(ctx.entry, ctx.pr, ctx.review, c.env.session, given, undefined, ask);
        expireExploration(ctx.entry.productRepo, ctx.pr.number, { wait: true });
        expireItem(ctx.entry.productRepo, [ctx.pr.number]);
        return c.json(done, 200);
      })
  );
}

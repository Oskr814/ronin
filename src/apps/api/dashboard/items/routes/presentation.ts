import { Hono } from 'hono';
import { sameIdentity } from '@platform/integrations/contract/common.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { log } from '@platform/logger.js';
import { getDb } from '@platform/db/db.js';
import { anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { ensureCompanion, keepCompanion } from '@domains/review/companion/launch.js';
import { stampCompanion } from '@domains/review/companion/store.js';
import { latestPresentation, requestPresentation } from '@domains/review/present/store.js';
import { filesContext } from '../service.js';
import { MAX_BODY, NO_PR } from './shared.js';

// A PR's presentation (#479), light since #898 part 3: made by the PR's
// companion, from its workshop's session.
export function presentationRoutes() {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      // The head's, or the last one made; null if none was asked for.
      .get('/:id/files/presentation', async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);

        const db = getDb();
        const presentation = ctx.files.headSha ? await latestPresentation(db, ctx.entry.productRepo, ctx.prNumber, ctx.files.headSha) : null;
        if (presentation?.status === 'pending' || presentation?.status === 'running')
          await keepCompanion(db, { repo: ctx.entry.productRepo, pr: ctx.prNumber }).catch(() => {});

        return c.json({ headSha: ctx.files.headSha, presentation }, 200);
      })
      // { again? }: the head's, made by the companion, which starts if it isn't up; again, made over.
      .post('/:id/files/presentation', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        if (!ctx.files.headSha) return c.json({ error: `GitHub no respondió: ${ctx.files.error ?? 'sin la cabeza del pull request'}` }, 502);

        const db = getDb();
        const repo = ctx.entry.productRepo;
        // ronin's PR, the one the connection's account opened, is told from the session that wrote it.
        const code = await codeOf(repo);
        const { row, existing } = await requestPresentation(db, {
          repo,
          pr: ctx.prNumber,
          headSha: ctx.files.headSha,
          by: c.env.session.login,
          source: sameIdentity(ctx.files.authorRef ?? null, code.code.actor.identity) ? 'run' : 'reading',
          again: given.again === true,
        });
        if (!existing) {
          await stampCompanion(db, repo, ctx.prNumber, 'watched_at');
          await ensureCompanion(db, { repo, pr: ctx.prNumber });
          log.info(`tablero: ${c.env.session.login} pidió presentar ${repo}#${ctx.prNumber} (${ctx.files.headSha.slice(0, 7)})`);
        }

        return c.json({ presentation: row }, 200);
      })
  );
}

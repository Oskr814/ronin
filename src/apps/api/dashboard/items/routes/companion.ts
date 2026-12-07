import { Hono } from 'hono';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { ensureCompanion, keepCompanion } from '@domains/review/companion/launch.js';
import { askPrQuestion, listPrQuestions, MAX_PR_QUESTION, MAX_PR_QUOTE, stampCompanion } from '@domains/review/companion/store.js';
import { prOfItem } from '../service.js';
import { MAX_BODY, NO_PR } from './shared.js';

const line = (n: unknown) => (Number.isInteger(n) && (n as number) > 0 ? (n as number) : null);

// A PR's companion (#898): what's asked about the lines selected in
// Archivos, answered by the agent of the PR's workshop, and Archivos saying
// it's open, which keeps that agent up.
export function companionRoutes() {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .get('/:id/files/questions', async (c) => {
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);

        const db = getDb();
        const questions = await listPrQuestions(db, ctx.entry.productRepo, ctx.prNumber);
        if (questions.some((q) => q.status === 'pending' || q.status === 'answering'))
          await keepCompanion(db, { repo: ctx.entry.productRepo, pr: ctx.prNumber }).catch(() => {});

        return c.json({ questions }, 200);
      })
      // { headSha, path, from?, to?, quote, question }: answered by the companion, which starts if it isn't up.
      .post('/:id/files/questions', onlyJson, jsonBody(MAX_BODY, 'falta la pregunta'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;

        const { headSha, path } = given;
        const question = typeof given.question === 'string' ? given.question.trim() : '';
        const quote = typeof given.quote === 'string' ? given.quote.slice(0, MAX_PR_QUOTE) : '';
        if (typeof headSha !== 'string' || !/^[0-9a-f]{7,40}$/.test(headSha) || typeof path !== 'string' || !path || path.length > 500)
          return c.json({ error: 'faltan el archivo o el commit de la pregunta' }, 400);
        if (!question || question.length > MAX_PR_QUESTION) return c.json({ error: `la pregunta va vacía o pasa de ${MAX_PR_QUESTION} caracteres` }, 400);

        const db = getDb();
        const repo = ctx.entry.productRepo;
        const from = line(given.from);
        const to = line(given.to) ?? from;
        const asked = await askPrQuestion(
          db,
          { repo, pr: ctx.prNumber, headSha, path, from: from && to ? Math.min(from, to) : null, to, quote, question },
          c.env.session.login,
        );
        await stampCompanion(db, repo, ctx.prNumber, 'watched_at');
        await ensureCompanion(db, { repo, pr: ctx.prNumber });
        log.info(`tablero: ${c.env.session.login} preguntó sobre ${repo}#${ctx.prNumber} ${path}`);

        return c.json({ question: asked }, 200);
      })
      // Archivos is open: the companion stays up while it is.
      .post('/:id/files/watch', async (c) => {
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);

        await stampCompanion(getDb(), ctx.entry.productRepo, ctx.prNumber, 'watched_at');

        return c.json({ ok: true }, 200);
      })
  );
}

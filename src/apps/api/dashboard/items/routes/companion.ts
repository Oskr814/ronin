import { Hono } from 'hono';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { ensureCompanion, keepCompanion } from '@domains/review/companion/launch.js';
import { askPrQuestion, listPrQuestions, MAX_PR_QUESTION, MAX_PR_QUOTE, stampCompanion } from '@domains/review/companion/store.js';
import { askChange, askChangeAction, ChangeRefused, listChanges, MAX_CHANGE_REQUEST } from '@domains/review/companion/changes-store.js';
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
      // The changes asked of the companion (part 6), and who owns the pending ones.
      .get('/:id/changes', async (c) => {
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);

        const db = getDb();
        const view = await listChanges(db, ctx.entry.productRepo, ctx.prNumber);
        if (
          view.changes.some((x) => x.status === 'pending' || x.status === 'working') ||
          view.actions.some((a) => a.status === 'pending' || a.status === 'running')
        )
          await keepCompanion(db, { repo: ctx.entry.productRepo, pr: ctx.prNumber }).catch(() => {});

        return c.json(view, 200);
      })
      // { headSha, request, path?, from?, to?, quote? }: a commit in the PR's workshop, not pushed.
      .post('/:id/changes', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;

        const request = typeof given.request === 'string' ? given.request.trim() : '';
        const path = typeof given.path === 'string' && given.path && given.path.length <= 500 ? given.path : null;
        if (typeof given.headSha !== 'string' || !/^[0-9a-f]{7,40}$/.test(given.headSha)) return c.json({ error: 'falta el commit del pedido' }, 400);
        if (!request || request.length > MAX_CHANGE_REQUEST) return c.json({ error: `el pedido va vacío o pasa de ${MAX_CHANGE_REQUEST} caracteres` }, 400);

        const db = getDb();
        const repo = ctx.entry.productRepo;
        const from = path ? line(given.from) : null;
        const to = path ? (line(given.to) ?? from) : null;
        const quote = typeof given.quote === 'string' ? given.quote.slice(0, MAX_PR_QUOTE) : '';
        try {
          const change = await askChange(
            db,
            { repo, pr: ctx.prNumber, headSha: given.headSha, path, from: from && to ? Math.min(from, to) : null, to, quote, request },
            c.env.session.login,
          );
          await stampCompanion(db, repo, ctx.prNumber, 'watched_at');
          await ensureCompanion(db, { repo, pr: ctx.prNumber });
          log.info(`tablero: ${c.env.session.login} pidió un cambio en ${repo}#${ctx.prNumber}`);

          return c.json({ change }, 200);
        } catch (error) {
          if (error instanceof ChangeRefused) return c.json({ error: error.message }, 409);
          throw error;
        }
      })
      // { action: send | discard | undo, message?, squash? }: done by the companion, which starts if it isn't up.
      .post('/:id/changes/actions', onlyJson, jsonBody(MAX_BODY, 'falta el cuerpo'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;

        const action = given.action;
        if (action !== 'send' && action !== 'discard' && action !== 'undo') return c.json({ error: 'acción desconocida' }, 400);
        const message = typeof given.message === 'string' ? given.message.slice(0, 5000) : undefined;
        const db = getDb();
        const repo = ctx.entry.productRepo;
        try {
          const asked = await askChangeAction(db, repo, ctx.prNumber, action, c.env.session.login, {
            ...(message !== undefined ? { message } : {}),
            squash: given.squash !== false,
          });
          await ensureCompanion(db, { repo, pr: ctx.prNumber });
          log.info(`tablero: ${c.env.session.login} pidió ${action} de los cambios de ${repo}#${ctx.prNumber}`);

          return c.json({ action: asked }, 200);
        } catch (error) {
          if (error instanceof ChangeRefused) return c.json({ error: error.message }, 409);
          throw error;
        }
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

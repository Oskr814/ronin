import { Hono } from 'hono';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { ensureCompanion, keepCompanion } from '@domains/review/companion/launch.js';
import {
  askPrQuestion,
  listPrQuestions,
  MAX_PR_QUESTION,
  MAX_PR_QUOTE,
  prQuestion,
  stampCompanion,
  threadOpener,
  resolveThread,
  deleteThread,
} from '@domains/review/companion/store.js';
import type { Asked, ChangeActionKind, ChangeAsked, SendHow } from '@domains/review/companion/types.js';
import { askChange, askChangeAction, ChangeRefused, listChanges, MAX_CHANGE_REQUEST } from '@domains/review/companion/changes-store.js';
import { prOfItem } from '../service.js';
import { MAX_BODY, NO_PR } from './shared.js';

// How the changes go to the PR, as the tablero says it; null if it doesn't.
function sendHow(given: unknown): SendHow | null {
  if (!given || typeof given !== 'object') return null;

  const how = given as Record<string, unknown>;
  if (typeof how.into === 'string') return { into: how.into.trim().toLowerCase() };
  if (typeof how.squash === 'string') return { squash: how.squash.slice(0, 5000) };
  if (how.each === true) return { each: true };

  return null;
}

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
      // { headSha, parentId, question }: one more in that question's thread, on its lines.
      .post('/:id/files/questions', onlyJson, jsonBody(MAX_BODY, 'falta la pregunta'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;

        const db = getDb();
        const repo = ctx.entry.productRepo;
        const { headSha } = given;
        const question = typeof given.question === 'string' ? given.question.trim() : '';
        if (typeof headSha !== 'string' || !/^[0-9a-f]{7,40}$/.test(headSha)) return c.json({ error: 'falta el commit de la pregunta' }, 400);
        if (!question || question.length > MAX_PR_QUESTION) return c.json({ error: `la pregunta va vacía o pasa de ${MAX_PR_QUESTION} caracteres` }, 400);

        let at: Omit<Asked, 'repo' | 'pr' | 'headSha' | 'question'>;
        if (given.parentId !== undefined) {
          const parent = typeof given.parentId === 'string' && /^\d+$/.test(given.parentId) ? given.parentId : null;
          const opener = parent ? await threadOpener(db, repo, ctx.prNumber, parent) : null;
          if (!opener) return c.json({ error: 'esa pregunta ya no está' }, 404);

          at = { path: opener.path, from: opener.from, to: opener.to, quote: opener.quote, parentId: opener.id };
        } else {
          const { path } = given;
          if (typeof path !== 'string' || !path || path.length > 500) return c.json({ error: 'faltan el archivo o el commit de la pregunta' }, 400);

          const from = line(given.from);
          const to = line(given.to) ?? from;
          const quote = typeof given.quote === 'string' ? given.quote.slice(0, MAX_PR_QUOTE) : '';
          at = { path, from: from && to ? Math.min(from, to) : null, to, quote };
        }

        const asked = await askPrQuestion(db, { repo, pr: ctx.prNumber, headSha, question, ...at }, c.env.session.login);
        await stampCompanion(db, repo, ctx.prNumber, 'watched_at');
        await ensureCompanion(db, { repo, pr: ctx.prNumber });
        log.info(`tablero: ${c.env.session.login} preguntó sobre ${repo}#${ctx.prNumber} ${at.path}${at.parentId ? ' (en un hilo)' : ''}`);

        return c.json({ question: asked }, 200);
      })
      // { resolved }: a thread of questions resolved, or open again, for everyone, as a review's on GitHub.
      .post('/:id/files/questions/:qid/resolve', onlyJson, jsonBody(MAX_BODY, 'falta si se resuelve'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;

        if (typeof given.resolved !== 'boolean') return c.json({ error: 'falta si se resuelve' }, 400);
        const qid = c.req.param('qid');
        const by = given.resolved ? c.env.session.login : null;
        const done = /^\d+$/.test(qid) && (await resolveThread(getDb(), ctx.entry.productRepo, ctx.prNumber, qid, by));
        if (!done) return c.json({ error: 'esa conversación ya no está' }, 404);

        return c.json({ resolvedBy: by }, 200);
      })
      // A thread of questions gone for everyone.
      .delete('/:id/files/questions/:qid', async (c) => {
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;

        const qid = c.req.param('qid');
        const done = /^\d+$/.test(qid) && (await deleteThread(getDb(), ctx.entry.productRepo, ctx.prNumber, qid));
        if (!done) return c.json({ error: 'esa conversación ya no está' }, 404);

        return c.json({}, 200);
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
      // { headSha, questionId }: the change ronin offered in that question's thread.
      .post('/:id/changes', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;

        if (typeof given.headSha !== 'string' || !/^[0-9a-f]{7,40}$/.test(given.headSha)) return c.json({ error: 'falta el commit del pedido' }, 400);

        const db = getDb();
        const repo = ctx.entry.productRepo;
        let asked: ChangeAsked;
        if (given.questionId !== undefined) {
          // What ronin offered in a question's thread, on that thread's lines.
          const id = typeof given.questionId === 'string' && /^\d+$/.test(given.questionId) ? given.questionId : null;
          const q = id ? await prQuestion(db, repo, ctx.prNumber, id) : null;
          if (!q?.proposedChange) return c.json({ error: 'ronin no ofreció un cambio ahí' }, 404);

          asked = {
            repo,
            pr: ctx.prNumber,
            headSha: given.headSha,
            path: q.path,
            from: q.from,
            to: q.to,
            quote: q.quote,
            request: q.proposedChange,
            questionId: q.id,
          };
        } else {
          const request = typeof given.request === 'string' ? given.request.trim() : '';
          const path = typeof given.path === 'string' && given.path && given.path.length <= 500 ? given.path : null;
          if (!request || request.length > MAX_CHANGE_REQUEST) return c.json({ error: `el pedido va vacío o pasa de ${MAX_CHANGE_REQUEST} caracteres` }, 400);

          const from = path ? line(given.from) : null;
          const to = path ? (line(given.to) ?? from) : null;
          const quote = typeof given.quote === 'string' ? given.quote.slice(0, MAX_PR_QUOTE) : '';
          asked = { repo, pr: ctx.prNumber, headSha: given.headSha, path, from: from && to ? Math.min(from, to) : null, to, quote, request };
        }
        try {
          const change = await askChange(db, asked, c.env.session.login);
          await stampCompanion(db, repo, ctx.prNumber, 'watched_at');
          await ensureCompanion(db, { repo, pr: ctx.prNumber });
          log.info(`tablero: ${c.env.session.login} pidió un cambio en ${repo}#${ctx.prNumber}`);

          return c.json({ change }, 200);
        } catch (error) {
          if (error instanceof ChangeRefused) return c.json({ error: error.message }, 409);
          throw error;
        }
      })
      // { action: send | discard | undo | bring | drop | redo }; send with how: { into: sha } | { squash: message } | { each: true }.
      // Done by the companion, which starts if it isn't up.
      .post('/:id/changes/actions', onlyJson, jsonBody(MAX_BODY, 'falta el cuerpo'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await prOfItem(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;

        const action = given.action;
        if (!['send', 'discard', 'undo', 'bring', 'drop', 'redo'].includes(action as string)) return c.json({ error: 'acción desconocida' }, 400);
        const how = sendHow(given.how);
        if (action === 'send' && !how) return c.json({ error: 'falta cómo se envían' }, 400);
        const db = getDb();
        const repo = ctx.entry.productRepo;
        try {
          const asked = await askChangeAction(db, repo, ctx.prNumber, action as ChangeActionKind, c.env.session.login, how ? { how } : {});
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

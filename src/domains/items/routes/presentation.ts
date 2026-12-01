import { sameLogin } from '@platform/github/login.js';
import { Hono } from 'hono';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { getDb } from '@platform/db/db.js';
import { anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal, visibleRuns } from '@domains/access/visible.js';
import { HISTORY_DAYS, itemKey } from '@domains/runs/data.js';
import { askQuestion, listQuestions, listReviewed, MAX_QUESTION, setReviewed } from '@domains/presentations/questions.js';
import { codeRuns } from '@domains/presentations/transcript.js';
import { getPresentation, latestPresentation, requestPresentation } from '@domains/presentations/store.js';
import { launchAnswerWorker, launchPresentWorker } from '@domains/presentations/launch.js';
import { repoGithub } from '../github.js';
import { itemRunKeys } from '../list.js';
import { filesContext } from '../service.js';
import { MAX_BODY, NO_PR, type FilesCtx } from './shared.js';

// Who wrote a PR's code, for its presentation and its questions (#479):
// ronin's own is told from the runs that wrote it, its issue's and its own.
async function writtenBy(access: DashboardEnv['Bindings']['access'], ctx: FilesCtx): Promise<{ runIds: string[]; issueNumber?: number }> {
  const repo = ctx.entry.productRepo;
  const gh = await repoGithub(ctx.entry);
  const issueNumber = gh?.prIssue[ctx.prNumber];
  const own = sameLogin(ctx.files.author, config.githubLogin);
  const keys = own ? [...itemRunKeys(`${repo}#${issueNumber ?? ctx.prNumber}`, gh), `${repo}#${ctx.prNumber}`] : [];
  const runIds = own ? codeRuns((await visibleRuns(access, HISTORY_DAYS)).filter((run) => keys.includes(itemKey(run)))) : [];
  return { runIds, ...(issueNumber !== undefined ? { issueNumber } : {}) };
}

// A part of the PR's presentation, as the tablero names it.
function partRef(ctx: FilesCtx, given: Record<string, unknown>) {
  const { headSha, path, part } = given;
  if (typeof headSha !== 'string' || !/^[0-9a-f]{7,40}$/.test(headSha) || typeof path !== 'string' || !Number.isInteger(part) || (part as number) < 0)
    return null;
  return { repo: ctx.entry.productRepo, pr: ctx.prNumber, headSha, path, part: part as number };
}

// A PR's presentation (#479), its questions and what each person found convincing.
export function presentationRoutes() {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      // Its presentation (#479): the head's, or the last one made; null if
      // none was asked for, or without a database to keep it.
      .get('/:id/files/presentation', async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const db = getDb();
        const repo = ctx.entry.productRepo;
        const presentation = db && ctx.files.headSha ? await latestPresentation(db, repo, ctx.prNumber, ctx.files.headSha) : null;
        // What's been asked about its parts, and what this person found convincing.
        const [questions, reviewed] =
          db && presentation
            ? await Promise.all([
                listQuestions(db, repo, ctx.prNumber, presentation.headSha),
                listReviewed(db, repo, ctx.prNumber, presentation.headSha, c.env.session.login),
              ])
            : [[], []];
        return c.json({ headSha: ctx.files.headSha, presentation, questions, reviewed }, 200);
      })
      // { again? }: the head's, made by its worker; again, made over.
      .post('/:id/files/presentation', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        const db = getDb();
        if (!db) return c.json({ error: 'presentar un pull request necesita la base de datos de ronin' }, 409);
        if (!ctx.files.headSha) return c.json({ error: `GitHub no respondió: ${ctx.files.error ?? 'sin la cabeza del pull request'}` }, 502);
        const repo = ctx.entry.productRepo;
        const { row, existing } = await requestPresentation(db, {
          repo,
          pr: ctx.prNumber,
          headSha: ctx.files.headSha,
          by: c.env.session.login,
          again: given.again === true,
        });
        if (!existing) {
          const { runIds, issueNumber } = await writtenBy(c.env.access, ctx);
          launchPresentWorker({ repo, pr: ctx.prNumber, headSha: ctx.files.headSha, runIds, ...(issueNumber !== undefined ? { issueNumber } : {}) });
          log.info(`tablero: ${c.env.session.login} pidió presentar ${repo}#${ctx.prNumber} (${ctx.files.headSha.slice(0, 7)}, ${runIds.length} corridas)`);
        }
        return c.json({ presentation: row }, 200);
      })
      // { headSha, path, part, question }: asked about one part of the presentation, answered by ronin.
      .post('/:id/files/presentation/questions', onlyJson, jsonBody(MAX_BODY, 'falta la pregunta'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        const db = getDb();
        if (!db) return c.json({ error: 'preguntar necesita la base de datos de ronin' }, 409);
        const at = partRef(ctx, given);
        const question = typeof given.question === 'string' ? given.question.trim() : '';
        if (!at || !question || question.length > MAX_QUESTION)
          return c.json({ error: !at ? 'falta la parte' : `la pregunta va vacía o pasa de ${MAX_QUESTION} caracteres` }, 400);
        const presentation = await getPresentation(db, at);
        if (!presentation?.data?.files.find((f) => f.path === at.path)?.parts[at.part]) return c.json({ error: 'esa parte no está en la presentación' }, 404);
        const asked = await askQuestion(db, at, question, c.env.session.login);
        const { runIds, issueNumber } = await writtenBy(c.env.access, ctx);
        launchAnswerWorker({
          repo: at.repo,
          questionId: asked.id,
          runIds: presentation.source === 'run' ? runIds : [],
          ...(issueNumber !== undefined ? { issueNumber } : {}),
        });
        log.info(`tablero: ${c.env.session.login} preguntó sobre ${at.repo}#${at.pr} ${at.path} (parte ${at.part + 1})`);
        return c.json({ question: asked }, 200);
      })
      // { headSha, path, part, on }: "Me convence", only the person's.
      .post('/:id/files/presentation/reviewed', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const db = getDb();
        if (!db) return c.json({ error: 'marcar una parte necesita la base de datos de ronin' }, 409);
        const at = partRef(ctx, given);
        if (!at) return c.json({ error: 'falta la parte' }, 400);
        await setReviewed(db, at, c.env.session.login, given.on !== false);
        return c.json({ reviewed: await listReviewed(db, at.repo, at.pr, at.headSha, c.env.session.login) }, 200);
      })
  );
}

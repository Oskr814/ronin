import { Hono } from 'hono';
import { getDb } from '@platform/db/db.js';
import { anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { keepCompanion } from '@domains/review/companion/launch.js';
import { lastAnalyzed, latestPresentation } from '@domains/review/present/store.js';
import type { PresentationRow } from '@domains/review/present/types.js';
import { commitsAfter } from '@domains/review/present/follow-up.js';
import { commitsOf } from '../commits.js';
import { filesContext } from '../service.js';
import { askAnalysis } from '../service/analysis.js';
import { MAX_BODY, NO_PR } from './shared.js';

type Ctx = NonNullable<Awaited<ReturnType<typeof filesContext>>>;

// The commits after the last analysis (#1149, part 4), for the chat's
// «N commits nuevos sin analizar». None while one is made, and none on
// ronin's own PR: its session updates its findings on each commit.
async function unanalyzedOf(ctx: Ctx, presentation: PresentationRow | null): Promise<{ commits: number; head: string } | null> {
  const head = ctx.files.headSha;
  if (!head || !presentation || presentation.source === 'run' || presentation.status === 'pending' || presentation.status === 'running') return null;

  const last = await lastAnalyzed(getDb(), ctx.entry.productRepo, ctx.prNumber);
  if (!last || last === head) return null;

  const { commits } = await commitsOf(ctx.entry, ctx.prNumber).catch(() => ({ commits: [] as Array<{ sha: string }> }));
  // Its head isn't in the PR any more (a force push): Analizar this PR again, whole.
  const after = commitsAfter(commits, last);

  return after ? { commits: after, head } : null;
}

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

        return c.json({ headSha: ctx.files.headSha, presentation, unanalyzed: await unanalyzedOf(ctx, presentation) }, 200);
      })
      // { again? }: the head's, made by the companion, which starts if it isn't up; again, made over.
      .post('/:id/files/presentation', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        if (!ctx.files.headSha) return c.json({ error: `GitHub no respondió: ${ctx.files.error ?? 'sin la cabeza del pull request'}` }, 502);

        const { row } = await askAnalysis(getDb(), ctx, { by: c.env.session.login, again: given.again === true });

        return c.json({ presentation: row }, 200);
      })
  );
}

import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { config } from '@platform/config/config.js';
import { loadRepos } from '@platform/config/repos.js';
import { subscriptionView } from './subscription-view.js';
import { visibleRepos } from '../access/visible.js';
import type { Access, DashboardEnv } from '@domains/access/types.js';
import { adminsOnly, anyObject, jsonBody, onlyJson } from '@platform/http/middleware.js';
import { metricsView, parsePeriod, requestMetricsView, visibleWorkspaces } from './view.js';
import { metricsWorkspaces } from './sync.js';
import { getDb } from '@platform/db/db.js';
import { listOutcomes } from '../develop/autonomy/outcomes.js';
import { computeAutonomy } from '../develop/autonomy/view.js';
import { readinessByRepo, titlesOf } from '../develop/autonomy/readiness.js';
import { decideProposal, listProposals, ProposalError } from '../develop/autonomy/improve.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { appendSettingsLog } from '@platform/config/settings-store.js';

// Métricas (#222, #234) from the dashboard, in Hono (#235, stage 6) —
// apps/api/routes.ts mounts them under /api/metrics. Admins only, and
// always of one workspace, the one the dashboard is in: the page sends it,
// and one the session doesn't see is a 404.
//   GET /?workspace=<slug>&days=7|30|90       how work moves in the workspace: what comes in and out, how long it takes, who carries it (#839)
//   GET /requests?workspace=<slug>&days=7|30|90&repo=<owner>/<repo>  how the portal's requests are attended to (#428, metrics/requests.ts)
//   GET /autonomy?workspace=<slug>&days=7|30|90&repo=<owner>/<repo>  what came of ronin's merged changes, by app and scope (#739, develop/autonomy/view.ts)
//   POST /autonomy/proposals/<id> { action: apply|dismiss }  what the periodic review proposed (#739)
//   GET /subscription?workspace=<slug>&account=<account>  how much of the plan of each Claude account the workspace runs on gets used (metrics/subscription-view.ts)

// What's wrong with the query, as a 400 with the schema's words.
const query = <T extends z.ZodType>(schema: T) =>
  zValidator('query', schema, (result, c) => {
    if (!result.success) return c.json({ error: result.error.issues[0]?.message ?? 'consulta inválida' }, 400);
  });

// 30 when it doesn't say.
const DAYS = z
  .string()
  .optional()
  .transform((v) => parsePeriod(v ?? null))
  .refine((days) => days !== null, 'days debe ser 7, 30 o 90');
const WORKSPACE = z
  .string()
  .optional()
  .transform((v) => v ?? '')
  .refine((v) => v !== '', 'falta el workspace');

// The workspace Métricas shows: one with a repo the session sees, with only
// those. A repo in no workspace isn't in any.
async function shownWorkspace(access: Access, slug: string) {
  const workspaces = await visibleWorkspaces((await visibleRepos(access)).map((entry) => entry.productRepo));

  return workspaces.find((w) => w.slug === slug) ?? null;
}

const noWorkspace = (slug: string) => ({ error: `no hay un workspace ${slug}` });

export function metricsRoutes() {
  return (
    new Hono<DashboardEnv>()
      // Experimental: turned off in Ajustes → General, it isn't there.
      .use('*', async (c, next) => (config.metricsEnabled ? next() : c.json({ error: 'no existe' }, 404)))
      .use('*', adminsOnly('solo los administradores ven las métricas'))
      .get('/', query(z.object({ days: DAYS, workspace: WORKSPACE })), async (c) => {
        const { days, workspace } = c.req.valid('query');
        const ws = await shownWorkspace(c.env.access, workspace);
        if (!ws) return c.json(noWorkspace(workspace), 404);

        return c.json(await metricsView([ws], days!, ws.slug), 200);
      })
      .get('/autonomy', query(z.object({ days: DAYS, workspace: WORKSPACE, repo: z.string().optional() })), async (c) => {
        const { days, workspace, repo } = c.req.valid('query');
        const ws = await shownWorkspace(c.env.access, workspace);
        if (!ws) return c.json(noWorkspace(workspace), 404);

        const repos = ws.repos;
        if (repo && !repos.includes(repo)) return c.json({ error: `no hay un repositorio ${repo}` }, 404);

        const db = getDb();
        const shown = repo ? [repo] : repos;
        const outcomes = await listOutcomes(db, { repos: shown, since: new Date(Date.now() - days! * 24 * 60 * 60 * 1000) });
        // What a scope's level is earned from: all its cases, not only the period's.
        const ready = await readinessByRepo(db, shown);
        const proposals = await listProposals(db, shown);
        // Where each repo's levels are set: its workspace's Autonomía.
        const byRepo = ready.byRepo.map((r) => ({ ...r, workspace: ws.slug }));
        const view = computeAutonomy(outcomes);
        // The requests the page names, by their title, to tell what each case was.
        const numbers = [
          ...view.recent.flatMap((o) => (o.requestNumber ? [o.requestNumber] : [])),
          ...byRepo.flatMap((r) => r.readiness.flatMap((x) => x.misses.flatMap((m) => (m.request ? [m.request] : [])))),
          ...proposals.flatMap((p) => p.cases.flatMap((c) => (/^P-(\d+)$/.exec(c) ? [Number(c.slice(2))] : []))),
        ];
        const titles = titlesOf(ready.requests, numbers);

        return c.json({ repos, repo: repo || null, days: days!, database: true, ...view, levels: ready.levels, byRepo, proposals, titles }, 200);
      })
      // A person's decision on what the periodic review proposed (#739).
      .post('/autonomy/proposals/:id', onlyJson, jsonBody(1024, 'falta la decisión'), anyObject(), async (c) => {
        const { action } = c.req.valid('json') as Record<string, unknown>;
        if (action !== 'apply' && action !== 'dismiss') return c.json({ error: 'action: apply o dismiss' }, 400);
        const db = getDb();
        const visible = await visibleRepos(c.env.access);
        const mine = await listProposals(
          db,
          visible.map((e) => e.productRepo),
          { all: true },
        );
        if (!mine.some((p) => p.id === c.req.param('id'))) return c.json({ error: 'Esa propuesta no existe.' }, 404);
        try {
          const done = await decideProposal(db, c.req.param('id'), action, c.env.session.login, (repo, fn) =>
            withActiveRepo(
              visible.find((e) => e.productRepo === repo)!,
              fn,
            ),
          );
          await appendSettingsLog({
            at: new Date().toISOString(),
            login: c.env.session.login,
            what: `Autonomía · ${done.repo} · propuesta ${done.id} (${done.target})`,
            from: 'abierta',
            to: action === 'apply' ? `aplicada${done.result ? `: ${done.result}` : ''}` : 'descartada',
          });
          return c.json({ proposal: done }, 200);
        } catch (error) {
          if (error instanceof ProposalError) return c.json({ error: error.message }, 400);
          throw error;
        }
      })
      .get('/requests', query(z.object({ days: DAYS, workspace: WORKSPACE, repo: z.string().optional() })), async (c) => {
        const { days, workspace, repo } = c.req.valid('query');
        const ws = await shownWorkspace(c.env.access, workspace);
        if (!ws) return c.json(noWorkspace(workspace), 404);
        if (repo && !ws.repos.includes(repo)) return c.json({ error: `no hay un repositorio ${repo}` }, 404);

        return c.json(await requestMetricsView(ws.repos, days!, repo || null), 200);
      })
      .get('/subscription', query(z.object({ workspace: WORKSPACE, account: z.string().optional() })), async (c) => {
        const { workspace, account } = c.req.valid('query');
        const ws = await shownWorkspace(c.env.access, workspace);
        if (!ws) return c.json(noWorkspace(workspace), 404);

        const view = await subscriptionView(
          {
            workspace: ws.slug,
            repos: ws.repos,
            entries: await loadRepos(),
            workspaces: await metricsWorkspaces(),
            // The person's workspaces (workspace-scope.ts): the only ones an account's line names.
            seen: (c.env.scope?.list ?? []).map((w) => ({ slug: w.slug, name: w.name })),
          },
          account || null,
        );
        if (!view) return c.json({ error: `no hay una cuenta de Claude ${account}` }, 404);

        return c.json(view, 200);
      })
  );
}

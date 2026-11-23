import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { loadRepos } from '@platform/config/repos.js';
import { subscriptionView } from './subscription-view.js';
import { visibleRepos } from '../access/visible.js';
import type { DashboardEnv } from '../access/http.js';
import { adminsOnly, anyObject, jsonBody, onlyJson } from '@platform/http/middleware.js';
import { metricsView, parsePeriod, requestMetricsView } from './index.js';
import { getDb } from '@platform/db/db.js';
import { listOutcomes } from '../autonomy/outcomes.js';
import { computeAutonomy, readinessOf } from '../autonomy/view.js';
import { LEVEL_NAME, LEVELS, LevelError, levelOf, listLevels, setLevel, type ReviewLevel } from '../autonomy/levels.js';
import { SCOPES, type Scope } from '@platform/agents/scope.js';
import { listRequests } from '../portal/requests.js';
import { decideProposal, listProposals, ProposalError } from '../autonomy/improve.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { appendSettingsLog } from '@platform/config/settings-store.js';
import { config } from '@platform/config/config.js';

// Métricas (#222, #234) from the dashboard, in Hono (#235, stage 6) —
// apps/api/routes.ts mounts them under /api/metrics. Admins only:
//   GET /?days=7|30|90&repo=<owner>/<repo>   how work moves in the repos: what comes in and out, how long it takes, who carries it
//   GET /requests?days=7|30|90&repo=<owner>/<repo>  how the portal's requests are attended to (#428, metrics/requests.ts)
//   GET /autonomy?days=7|30|90&repo=<owner>/<repo>  what came of ronin's merged changes, by app and scope (#739, autonomy/view.ts)
//   POST /autonomy/level { repo, app, scope, level }  a scope's level of review, never above its ceiling (#739)
//   POST /autonomy/proposals/<id> { action: apply|dismiss }  what the periodic review proposed (#739)
//   GET /subscription?account=<account>      how much of each Claude account's plan gets used, and ronin's share (metrics/subscription-view.ts)

// What's wrong with the query, as a 400 with the schema's words.
const query = <T extends z.ZodType>(schema: T) =>
  zValidator('query', schema, (result, c) => {
    if (!result.success) return c.json({ error: result.error.issues[0]?.message ?? 'consulta inválida' }, 400);
  });

export function metricsRoutes() {
  return (
    new Hono<DashboardEnv>()
      .use('*', adminsOnly('solo los administradores ven las métricas'))
      .get(
        '/',
        query(
          z.object({
            // 30 when it doesn't say.
            days: z
              .string()
              .optional()
              .transform((v) => parsePeriod(v ?? null))
              .refine((days) => days !== null, 'days debe ser 7, 30 o 90'),
            repo: z.string().optional(),
          }),
        ),
        async (c) => {
          const { days, repo } = c.req.valid('query');
          const repos = (await visibleRepos(c.env.access)).map((entry) => entry.productRepo);
          if (repo && !repos.includes(repo)) return c.json({ error: `no hay un repositorio ${repo}` }, 404);
          return c.json(await metricsView(repos, days!, repo || null), 200);
        },
      )
      .get(
        '/autonomy',
        query(
          z.object({
            days: z
              .string()
              .optional()
              .transform((v) => parsePeriod(v ?? null))
              .refine((days) => days !== null, 'days debe ser 7, 30 o 90'),
            repo: z.string().optional(),
          }),
        ),
        async (c) => {
          const { days, repo } = c.req.valid('query');
          const repos = (await visibleRepos(c.env.access)).map((entry) => entry.productRepo);
          if (repo && !repos.includes(repo)) return c.json({ error: `no hay un repositorio ${repo}` }, 404);
          const db = getDb();
          const shown = repo ? [repo] : repos;
          const outcomes = db ? await listOutcomes(db, { repos: shown, since: new Date(Date.now() - days! * 24 * 60 * 60 * 1000) }) : [];
          // What a scope's level is earned from: all its cases, not only the period's.
          const all = db ? await listOutcomes(db, { repos: shown }) : [];
          const levels = db ? await listLevels(db, shown) : [];
          const shadows = (await listRequests()).flatMap((r) =>
            shown.includes(r.repo) && r.shadow?.agreed !== undefined && SCOPES.includes(r.shadow.scope as Scope)
              ? [{ repo: r.repo, app: r.app, scope: r.shadow.scope as Scope, agreed: r.shadow.agreed }]
              : [],
          );
          const byRepo = shown.map((name) => ({
            repo: name,
            readiness: readinessOf(
              all.filter((o) => o.repo === name),
              levels.filter((l) => l.repo === name),
              shadows.filter((s) => s.repo === name),
            ),
          }));
          const proposals = db ? await listProposals(db, shown) : [];
          return c.json({ repos, repo: repo || null, days: days!, database: db !== null, ...computeAutonomy(outcomes), levels, byRepo, proposals }, 200);
        },
      )
      // A scope's level, raised or lowered by a person (#739): never above its ceiling.
      .post('/autonomy/level', onlyJson, jsonBody(4 * 1024, 'falta el nivel'), anyObject(), async (c) => {
        const body = c.req.valid('json');
        const { repo, app, scope, level } = body as Record<string, unknown>;
        const repos = (await visibleRepos(c.env.access)).map((entry) => entry.productRepo);
        if (typeof repo !== 'string' || !repos.includes(repo)) return c.json({ error: `no hay un repositorio ${String(repo)}` }, 404);
        if (typeof app !== 'string' || !app.trim()) return c.json({ error: 'falta la aplicación' }, 400);
        if (!SCOPES.includes(scope as Scope)) return c.json({ error: 'scope: A1, A2, A3 o A4' }, 400);
        if (!LEVELS.includes(level as ReviewLevel)) return c.json({ error: 'level: review, shadow, tacit o free' }, 400);
        const db = getDb();
        if (!db) return c.json({ error: 'Sin base de datos, ronin no guarda los niveles de autonomía.' }, 409);
        const before = await levelOf(db, { repo, app, scope: scope as Scope });
        try {
          await setLevel(db, { repo, app, scope: scope as Scope, level: level as ReviewLevel, by: c.env.session.login });
        } catch (error) {
          if (error instanceof LevelError) return c.json({ error: error.message }, 400);
          throw error;
        }
        await appendSettingsLog(config.settings.dataDir, {
          at: new Date().toISOString(),
          login: c.env.session.login,
          what: `Autonomía · ${repo} · ${app} · ${scope}`,
          from: LEVEL_NAME[before],
          to: LEVEL_NAME[level as ReviewLevel],
        });
        return c.json({ levels: await listLevels(db, [repo]) }, 200);
      })
      // A person's decision on what the periodic review proposed (#739).
      .post('/autonomy/proposals/:id', onlyJson, jsonBody(1024, 'falta la decisión'), anyObject(), async (c) => {
        const { action } = c.req.valid('json') as Record<string, unknown>;
        if (action !== 'apply' && action !== 'dismiss') return c.json({ error: 'action: apply o dismiss' }, 400);
        const db = getDb();
        if (!db) return c.json({ error: 'Sin base de datos, no hay propuestas.' }, 409);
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
          await appendSettingsLog(config.settings.dataDir, {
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
      .get(
        '/requests',
        query(
          z.object({
            days: z
              .string()
              .optional()
              .transform((v) => parsePeriod(v ?? null))
              .refine((days) => days !== null, 'days debe ser 7, 30 o 90'),
            repo: z.string().optional(),
          }),
        ),
        async (c) => {
          const { days, repo } = c.req.valid('query');
          const repos = (await visibleRepos(c.env.access)).map((entry) => entry.productRepo);
          if (repo && !repos.includes(repo)) return c.json({ error: `no hay un repositorio ${repo}` }, 404);
          return c.json(await requestMetricsView(repos, days!, repo || null), 200);
        },
      )
      .get('/subscription', query(z.object({ account: z.string().optional() })), async (c) => {
        const account = c.req.valid('query').account || null;
        const view = await subscriptionView(await loadRepos(), account);
        if (!view) return c.json({ error: `no hay una cuenta de Claude ${account}` }, 404);
        return c.json(view, 200);
      })
  );
}

import { Hono } from 'hono';
import { z } from 'zod';
import { loadRepos } from '@platform/config/repos.js';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { log } from '@platform/logger.js';
import { maskCredentials } from '@platform/mask-credentials.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { connectedGithubToken } from '@domains/access/my-accounts.js';
import { can } from '@domains/access/team.js';
import { visibleRepos } from '@domains/access/visible.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { sendIssue } from '@domains/report/create.js';
import { similarIssues } from '@domains/report/similar.js';
import { keepRequest, REPORT_WORKER, takeResult } from '@domains/report/store.js';
import { installOf, onGithub, versionOf } from '@domains/report/template.js';

// Reporting an error of the dashboard itself, under /api/report: an issue in
// its public repository.
//   POST /api/report/similar        { text }: the issues that look like it; null, it couldn't be checked
//   POST /api/report/place          { page, browser }: what the issue says of the installation, and
//                                   whether it goes with the person's account or in GitHub's form
//   POST /api/report/proposal       { text, page, change? }: the agent completes it, or changes what the
//                                   card says; answers its id, null without an agent to ask
//   GET  /api/report/proposal/<id>  how it goes
//   POST /api/report/issue          { draft, place }: created, or the address of the form filled in

const MAX_BODY = 200_000;
const pages = ['today', 'item', 'requests', 'meetings', 'deploys', 'metrics', 'explorations', 'settings', 'project'] as const;
const browsers = ['Chrome', 'Edge', 'Firefox', 'Safari', 'Otro navegador'] as const;

const text = z.string({ error: 'Falta contar qué pasa.' }).trim().min(1, 'Falta contar qué pasa.').max(10_000, 'El texto es demasiado largo.');
const place = z.object({ page: z.enum(pages), browser: z.enum(browsers) });
const optional = (max: number, error: string) => z.string().max(max, error).default('');
const draft = z.object({
  title: z.string().trim().min(1, 'Falta el título.').max(256, 'El título es demasiado largo.'),
  what: text,
  steps: z.string().trim().min(1, 'Falta cómo se reproduce.').max(10_000, 'Los pasos son demasiado largos.'),
  cause: optional(10_000, 'La causa es demasiado larga.'),
  logs: optional(30_000, 'Los logs son demasiado largos: deja las líneas que importan.'),
});
const change = z.object({ draft, ask: z.string().trim().min(1, 'Falta el cambio.').max(4000, 'El cambio es demasiado largo.') });

// A token of the demo's simulator isn't GitHub's.
const tokenOf = async (login: string) => (onGithub() ? connectedGithubToken(login) : null);

export function reportRoutes() {
  const json = jsonBody(MAX_BODY, 'No llegó completo.');

  return new Hono<DashboardEnv>()
    .onError(onError)
    .use('*', onlyJson)
    .post('/place', json, body(place), async (c) =>
      c.json({ install: installOf(), version: versionOf(c.req.valid('json')), account: Boolean(await tokenOf(c.env.session.login)) }, 200),
    )
    .post('/similar', json, body(z.object({ text })), async (c) => {
      // Nothing of the demo leaves the machine.
      if (!onGithub()) return c.json({ issues: null }, 200);

      const repos = (await loadRepos()).map((r) => r.productRepo);
      const issues = await similarIssues(maskCredentials(c.req.valid('json').text), repos, await tokenOf(c.env.session.login));

      return c.json({ issues }, 200);
    })
    .post('/proposal', json, body(z.object({ text, page: z.enum(pages), change: change.optional() })), async (c) => {
      const asked = c.req.valid('json');
      // With the agent of the workspace the page is in, for who may give it work.
      const entry = (await visibleRepos(c.env.access)).find((r) => can(c.env.access, r.productRepo, 'acciones'));
      if (!entry || !onGithub()) return c.json({ id: null }, 200);

      const id = await keepRequest(c.env.session.login, { text: maskCredentials(asked.text), page: asked.page, change: asked.change ?? null });
      try {
        launchWorker(REPORT_WORKER, { repo: entry.productRepo, id });
      } catch (error) {
        log.error('reporte de un error: no se pudo pedir la propuesta', error);

        return c.json({ id: null }, 200);
      }

      return c.json({ id }, 200);
    })
    .get('/proposal/:id', async (c) => c.json(await takeResult(c.env.session.login, c.req.param('id')), 200))
    .post('/issue', json, body(z.object({ draft, place })), async (c) => {
      const asked = c.req.valid('json');

      return c.json(await sendIssue(asked.draft, asked.place, await tokenOf(c.env.session.login)), 200);
    });
}

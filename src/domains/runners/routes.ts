import { Hono } from 'hono';
import { config } from '@platform/config/config.js';
import { install } from '@platform/config/reach.js';
import { getDb } from '@platform/db/db.js';
import { adminsOnly, anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { compareVersions } from '@platform/version/releases.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { record } from '@domains/workspaces/settings.js';
import { addRunner, askInstall, centralRuns, listRunners, pauseRunner, removeRunner, renewCode, setCentralRuns, workspaceIdOf } from './store.js';
import type { RunnersView } from './types.js';

// Ajustes → Workspaces → <workspace> → Runners (#1340), admins only. Under /api/settings:
//   GET  /workspaces/<slug>/runners              its machines, and how each is
//   POST /workspaces/<slug>/runners              { name, slots }: one more, with its code
//   POST /workspaces/<slug>/runners/central      { use }: how much the central node is used
//   POST /workspaces/<slug>/runners/<id>/code    another code, while its machine hasn't joined
//   POST /workspaces/<slug>/runners/<id>/pause   { paused }
//   POST /workspaces/<slug>/runners/<id>/install tries again what failed: its agent's program (#1381), its update (#1357)
//   POST /workspaces/<slug>/runners/<id>/remove  out, and its credential with it

const WHAT = 'Workspaces';

const isBehind = (version: string | undefined) => Boolean(version && config.version && compareVersions(config.version, version) > 0);

async function view(workspaceId: string): Promise<RunnersView> {
  return {
    url: install().people === 'one' ? null : config.dashboard.url,
    takesRuns: config.remoteRuns,
    central: await centralRuns(getDb(), workspaceId),
    version: config.version,
    runners: (await listRunners(getDb(), workspaceId)).map((r) => ({ ...r, behind: isBehind(r.machine?.version) })),
  };
}

const USE = { any: 'como a cualquier runner', busy: 'solo si los demás están ocupados', never: 'nunca' };

export function runnersRoutes() {
  const admins = adminsOnly('solo los administradores ven los runners');
  const json = () => jsonBody(4_000, 'pedido inválido');
  const log = (login: string, slug: string, name: string, from: string, to: string) => record({ login, what: `${WHAT} · ${slug} · Runner ${name}`, from, to });

  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/workspaces/:slug/runners', admins, async (c) => c.json(await view(await workspaceIdOf(getDb(), c.req.param('slug') ?? '')), 200))
    .post('/workspaces/:slug/runners', admins, onlyJson, json(), anyObject(), async (c) => {
      const slug = c.req.param('slug') ?? '';
      const workspace = await workspaceIdOf(getDb(), slug);
      const { id, name, code } = await addRunner(getDb(), workspace, c.req.valid('json'), c.env.session.login);
      await log(c.env.session.login, slug, name, 'sin agregar', 'agregado');

      return c.json({ ...(await view(workspace)), added: { id, code } }, 200);
    })
    .post('/workspaces/:slug/runners/central', admins, onlyJson, json(), anyObject(), async (c) => {
      const slug = c.req.param('slug') ?? '';
      const workspace = await workspaceIdOf(getDb(), slug);
      const { from, to } = await setCentralRuns(getDb(), workspace, c.req.valid('json').use);
      if (from !== to) await record({ login: c.env.session.login, what: `${WHAT} · ${slug} · Uso del nodo central`, from: USE[from], to: USE[to] });

      return c.json(await view(workspace), 200);
    })
    .post('/workspaces/:slug/runners/:id{[0-9]+}/code', admins, onlyJson, async (c) => {
      const workspace = await workspaceIdOf(getDb(), c.req.param('slug') ?? '');
      const id = c.req.param('id');
      const code = await renewCode(getDb(), workspace, id);

      return c.json({ ...(await view(workspace)), added: { id, code } }, 200);
    })
    .post('/workspaces/:slug/runners/:id{[0-9]+}/pause', admins, onlyJson, json(), anyObject(), async (c) => {
      const slug = c.req.param('slug') ?? '';
      const workspace = await workspaceIdOf(getDb(), slug);
      const paused = c.req.valid('json').paused === true;
      const name = await pauseRunner(getDb(), workspace, c.req.param('id'), paused);
      await log(c.env.session.login, slug, name, paused ? 'en marcha' : 'en pausa', paused ? 'en pausa' : 'en marcha');

      return c.json(await view(workspace), 200);
    })
    .post('/workspaces/:slug/runners/:id{[0-9]+}/install', admins, onlyJson, async (c) => {
      const workspace = await workspaceIdOf(getDb(), c.req.param('slug') ?? '');
      await askInstall(getDb(), workspace, c.req.param('id'));

      return c.json(await view(workspace), 200);
    })
    .post('/workspaces/:slug/runners/:id{[0-9]+}/remove', admins, onlyJson, async (c) => {
      const slug = c.req.param('slug') ?? '';
      const workspace = await workspaceIdOf(getDb(), slug);
      const name = await removeRunner(getDb(), workspace, c.req.param('id'));
      await log(c.env.session.login, slug, name, 'agregado', 'quitado');

      return c.json(await view(workspace), 200);
    });
}

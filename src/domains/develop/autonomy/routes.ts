import { Hono } from 'hono';
import { adminsOnly, anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { autonomyView, setAutonomyLevel } from './settings.js';

// Ajustes → a workspace's Autonomía (#739), under /api/settings next to the
// rest of Ajustes:
//   GET  /workspaces/<slug>/autonomy   how much review each scope of each app of its repos needs
//   POST /workspaces/<slug>/autonomy   { repo, app, scope, level } sets one, { repo, app, scope, tacitHours } its tacit window
export function autonomyRoutes() {
  const json = () => jsonBody(256 * 1024, 'el pedido no llegó bien');
  const workspaces = adminsOnly('solo los administradores manejan los workspaces');

  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/workspaces/:slug/autonomy', workspaces, async (c) => c.json(await autonomyView(c.req.param('slug') ?? ''), 200))
    .post('/workspaces/:slug/autonomy', workspaces, onlyJson, json(), anyObject(), async (c) =>
      c.json(await setAutonomyLevel(c.env.session.login, c.req.param('slug') ?? '', c.req.valid('json')), 200),
    );
}

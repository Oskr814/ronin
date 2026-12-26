import type { IncomingMessage, ServerResponse } from 'node:http';
import { Hono } from 'hono';
import { config } from '@platform/config/config.js';
import { loadRepos } from '@platform/config/repos.js';
import { body, onError, onlyJson } from '@platform/http/middleware.js';
import { setMailPrefs } from '@domains/access/accounts.js';
import type { PortalUser } from '@domains/access/types.js';
import { missingPortalConfig } from '@domains/portal/http.js';
import { doingOf } from '@domains/portal/doing.js';
import { mailsSchema, personOverview } from '@domains/portal/routes.js';
import { requestRoutes } from '@domains/portal/routes-requests.js';
import { updateRoutes } from '@domains/portal/routes-updates.js';
import type { PersonEnv, PortalDeps } from '@domains/portal/types.js';
import { answer } from './http/hono.js';
import { askerChatRoutes } from './asker-chat.js';
import { askerLiveRoutes } from './asker-live.js';

// The API of whoever has the role Pedidos in the dashboard (#1467): an app
// apart, with only what's theirs. It isn't the dashboard's (routes.ts) with
// some routes closed: a route added there doesn't exist here, so what they
// can't do needs nobody to remember it.
//   GET /api/portal/me          who they are, the apps they can ask in and today's limit
//   POST /api/portal/mails      the emails about their requests they want (#461)
//   /api/portal/requests…       their requests, as the portal's (domains/portal/routes-requests.ts)
//                               stopping it and taking a message back (asker-chat.ts),
//                               and their prototypes' page, to change it live (asker-live.ts)
//   /api/portal/updates…        Novedades (domains/portal/routes-updates.ts)
const deps: PortalDeps = { entries: loadRepos, inDashboard: true, doing: doingOf };

export const askerApp = new Hono<PersonEnv>()
  .onError(onError)
  .notFound((c) => c.json({ error: 'no existe' }, 404))
  .use('*', onlyJson)
  .get('/api/portal/me', async (c) =>
    c.json(
      {
        ...(await personOverview(c.env.person!, config.portal, deps)),
        // How many are worked at once before they can start another.
        atOnce: config.portal.atOnceLimit,
        // Where the portal is, while both live together.
        portalUrl: missingPortalConfig(config.portal).length ? null : config.portal.url,
      },
      200,
    ),
  )
  .post('/api/portal/mails', body(mailsSchema), async (c) => c.json({ mails: await setMailPrefs(c.env.person!.id, c.req.valid('json')) }, 200))
  .route('/api/portal/requests', requestRoutes(config.portal, deps))
  .route('/api/portal/requests', askerChatRoutes(deps))
  .route('/api/portal/requests', askerLiveRoutes())
  .route('/api/portal/updates', updateRoutes(config.portal, deps));

export type AskerApi = typeof askerApp;

export const handleAsker = (req: IncomingMessage, res: ServerResponse, person: PortalUser): Promise<void> => answer(askerApp, req, res, { person });

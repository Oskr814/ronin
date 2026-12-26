import { Hono } from 'hono';
import { z } from 'zod';
import { config } from '@platform/config/config.js';
import { body } from '@platform/http/middleware.js';
import { grantedApps } from '@domains/portal/apps.js';
import { stopRequest, withdrawMessage } from '@domains/portal/asker-chat.js';
import { personView } from '@domains/portal/person-view.js';
import { getRequest } from '@domains/portal/requests.js';
import type { PersonEnv, PortalDeps, PortalRequest } from '@domains/portal/types.js';

// What the chat of the role Pedidos adds to the portal's (#1467) — asker.ts
// mounts it under /api/portal/requests:
//   POST /<n>/stop        ronin leaves what it's at, and waits for what they write
//   POST /<n>/withdraw    { message }: the one just sent, before it's read
// Another person's request answers as one that doesn't exist.

const missing = { error: 'No existe ese pedido.' };

export function askerChatRoutes(deps: PortalDeps) {
  const owned = async (n: string, user: string): Promise<PortalRequest | null> => {
    const request = /^\d+$/.test(n) ? await getRequest(Number(n)) : undefined;

    return request?.userId === user ? request : null;
  };
  const view = async (r: PortalRequest, grants: Parameters<typeof grantedApps>[0]) =>
    personView(
      r,
      grantedApps(grants, await deps.entries()).find((a) => a.repo === r.repo && a.app === r.app),
      deps.doing?.(r.number),
    );

  return new Hono<PersonEnv>()
    .post('/:n/stop', async (c) => {
      const { id, grants } = c.env.person!;
      const request = await owned(c.req.param('n'), id);
      if (!request) return c.json(missing, 404);

      return c.json(await view(await stopRequest(request.number), grants), 200);
    })
    .post('/:n/withdraw', body(z.object({ message: z.number({ error: 'Falta el mensaje.' }) })), async (c) => {
      const { id, grants } = c.env.person!;
      const request = await owned(c.req.param('n'), id);
      if (!request) return c.json(missing, 404);

      return c.json(await view(await withdrawMessage(request.number, c.req.valid('json').message, deps.launch), grants), 200);
    });
}

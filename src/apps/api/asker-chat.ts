import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { body } from '@platform/http/middleware.js';
import { grantedApps } from '@domains/portal/apps.js';
import { stopRequest, withdrawMessage } from '@domains/portal/asker-chat.js';
import { getRequest } from '@domains/portal/requests.js';
import { answerSimilar, followRequest, readableIn } from '@domains/portal/similar.js';
import { viewFor } from '@domains/portal/similar-view.js';
import type { PersonEnv, PortalDeps, PortalRequest } from '@domains/portal/types.js';

// What the chat of the role Pedidos adds to the portal's (#1467) — asker.ts
// mounts it under /api/portal/requests:
//   POST /<n>/stop        ronin leaves what it's at, and waits for what they write
//   POST /<n>/withdraw    { message }: the one just sent, before it's read
//   POST /<n>/similar     { same }: whether what they wrote is one of the requests listed
//   POST /<n>/follow      { on }: another person's, to hear when it reaches the application
// But for that last one, another person's request answers as one that doesn't exist.

const missing = { error: 'No existe ese pedido.' };

export function askerChatRoutes(deps: PortalDeps) {
  const requestOf = async (c: Context<PersonEnv>): Promise<PortalRequest | undefined> => {
    const n = c.req.param('n') ?? '';

    return /^\d+$/.test(n) ? getRequest(Number(n)) : undefined;
  };
  const owned = async (c: Context<PersonEnv>): Promise<PortalRequest | null> => {
    const request = await requestOf(c);

    return request?.userId === c.env.person!.id ? request : null;
  };
  const appsOf = async (c: Context<PersonEnv>) => grantedApps(c.env.person!.grants, await deps.entries());
  const view = async (c: Context<PersonEnv>, r: PortalRequest) => viewFor(r, c.env.person!.id, await appsOf(c), deps);

  return new Hono<PersonEnv>()
    .post('/:n/stop', async (c) => {
      const request = await owned(c);
      if (!request) return c.json(missing, 404);

      return c.json(await view(c, await stopRequest(request.number)), 200);
    })
    .post('/:n/withdraw', body(z.object({ message: z.number({ error: 'Falta el mensaje.' }) })), async (c) => {
      const request = await owned(c);
      if (!request) return c.json(missing, 404);

      return c.json(await view(c, await withdrawMessage(request.number, c.req.valid('json').message, deps.launch)), 200);
    })
    .post('/:n/similar', body(z.object({ same: z.boolean({ error: 'Falta elegir si es uno de esos.' }) })), async (c) => {
      const request = await owned(c);
      if (!request) return c.json(missing, 404);

      return c.json(await view(c, await answerSimilar(request.number, c.req.valid('json').same, deps.launch)), 200);
    })
    .post('/:n/follow', body(z.object({ on: z.boolean({ error: 'Falta elegir si avisar.' }) })), async (c) => {
      const request = await requestOf(c);
      const { id } = c.env.person!;
      if (!request || request.userId === id || !readableIn(await appsOf(c), request)) return c.json(missing, 404);

      return c.json(await view(c, await followRequest(request.number, id, c.req.valid('json').on)), 200);
    });
}

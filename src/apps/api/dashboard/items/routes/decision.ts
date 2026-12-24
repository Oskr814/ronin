import { Hono } from 'hono';
import { anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import type { Wake } from '../types.js';
import { decideFor } from '../service/acts.js';
import { MAX_BODY } from './shared.js';

// On a PR ronin opened: approve and merge it, ask for an adjustment, or close it, as the person (#195).
export function decisionRoutes({ wake }: { wake?: Wake } = {}) {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      // { decision: approve | merge | adjust-line | close | answer | notes | draft | ready, text?, headSha?, closeIssue?, path?, subject?, side?, line?, startLine?, notes? }
      .post('/:id/decision', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const person = { session: c.env.session, access: c.env.access };

        return c.json(await decideFor(person, c.req.param('id'), c.req.valid('json'), wake), 200);
      })
  );
}

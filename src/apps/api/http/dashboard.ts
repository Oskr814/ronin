import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Access } from '@domains/access/access.js';
import type { Session } from '@domains/access/http.js';
import { scopeRequest } from '@domains/access/workspace-scope.js';
import { dashboardApp } from '../routes.js';
import { answer } from './hono.js';

// The dashboard's API (#65), all behind the session: tailnet.ts checks it,
// and the repos it sees (#106), before any of this runs. Every route is in
// Hono now (#235, stage 6), each group with its domain: server/
// apps/api/routes.ts mounts them. Always answers, a 404 for a path no group has.
// The repos it sees are the workspace's the page is in (workspace-scope.ts).
export async function handleDashboard(req: IncomingMessage, res: ServerResponse, path: string, session: Session, access: Access): Promise<boolean> {
  const scoped = await scopeRequest(req, path, access);
  await answer(dashboardApp, req, res, { session, access: scoped.access, scope: scoped.scope });
  return true;
}

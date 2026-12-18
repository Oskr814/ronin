import type { IncomingMessage, ServerResponse } from 'node:http';
import { Hono } from 'hono';
import { getDb } from '@platform/db/db.js';
import type { Access, Session } from '@domains/access/types.js';
import { relayedBy } from '@domains/previews/live-edit/store.js';
import { liveRelayRoutes, type LiveRelayEnv } from '@apps/api/dashboard/live-relay.js';
import { wake } from '../routes.js';
import { answer } from './hono.js';

// The way in of a preview's chat process (#1084): not a person's session but
// the process's key, made when it opened, and the login of whoever entered
// its chat by a link of the dashboard. That person's access, as it is now,
// and only the conversation of the preview's PR (dashboard/live-relay.ts).

export const LIVE_RELAY_PREFIX = '/api/live-relay/';
export const RELAY_KEY = 'x-ronin-relay';
export const RELAY_LOGIN = 'x-ronin-relay-login';

const app = new Hono<LiveRelayEnv>().notFound((c) => c.json({ error: 'no existe' }, 404)).route('/api/live-relay/:session', liveRelayRoutes({ wake }));

export interface RelayDeps {
  accessOf: (session: Session) => Promise<Access>;
  // The GitHub token it acts with, as for the person's own session.
  tokenOf: (login: string) => Promise<string>;
}

export async function handleLiveRelay(req: IncomingMessage, res: ServerResponse, path: string, deps: RelayDeps): Promise<void> {
  const id = path.slice(LIVE_RELAY_PREFIX.length).split('/')[0] ?? '';
  const header = (name: string) => {
    const value = req.headers[name];

    return typeof value === 'string' ? value : '';
  };
  const login = header(RELAY_LOGIN);
  const live = /^[\w-]{1,40}$/.test(id) ? await relayedBy(getDb(), id, header(RELAY_KEY), login) : null;
  if (!live) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify({ error: 'sin acceso' }));
    return;
  }

  const session: Session = { login, token: await deps.tokenOf(login) };
  await answer(app, req, res, { session, access: await deps.accessOf(session), live });
}

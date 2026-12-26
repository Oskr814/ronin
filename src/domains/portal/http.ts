import type { IncomingMessage } from 'node:http';
import { getUser } from '@domains/access/accounts.js';
import type { PersonEnv, PortalConfig } from './types.js';
import type { PortalUser } from '@domains/access/types.js';
import { readPortalSession } from '@domains/access/session.js';

// What the portal's routes (routes.ts, routes-requests.ts) share: how it's
// set up, and who's asking.

// What's missing for the portal to run; empty means it can.
export function missingPortalConfig(config: PortalConfig): string[] {
  const missing: string[] = [];
  if (!config.url) missing.push('PORTAL_URL');
  if (config.sessionSecret.length < 32) missing.push('PORTAL_SESSION_SECRET (32+ caracteres)');
  return missing;
}

// Behind Cloudflare's tunnel and nginx-proxy-manager the socket is the
// proxy's: the client is in Cloudflare's header.
export function clientIp(req: IncomingMessage): string {
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf) return cf;
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) return forwarded.split(',')[0].trim();
  return req.socket.remoteAddress ?? 'desconocida';
}

// The account behind a request's cookie: it exists, isn't disabled, and its
// password hasn't changed since the cookie was made.
// Who's behind a request: who the listener says, or the portal's cookie.
export const personOf = async (env: PersonEnv['Bindings'], config: PortalConfig): Promise<PortalUser | null> =>
  env.person ?? (await portalUser(env.incoming, config));

export async function portalUser(req: IncomingMessage, config: PortalConfig): Promise<PortalUser | null> {
  const session = readPortalSession(req, config.sessionSecret);
  if (!session) return null;
  const user = await getUser(session.userId);
  return user && !user.disabled && user.passwordHash && user.sessionVersion === session.version ? user : null;
}

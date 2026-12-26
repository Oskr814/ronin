import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { log } from '@platform/logger.js';
import { body, jsonBody, onError, type NodeEnv } from '@platform/http/middleware.js';
import { findUserByEmail, mailPrefs, normalizeEmail, recordLogin, redeemLink, setMailPrefs, userForLink } from '@domains/access/accounts.js';
import type { PortalConfig, PortalDeps } from './types.js';
import type { PortalUser } from '@domains/access/types.js';
import { grantedApps } from './apps.js';
import { burnPasswordCheck, hashPassword, passwordProblem, verifyPassword } from '@domains/access/password.js';
import { RateLimit, takeAttempt, undoAttempt, type Attempt } from './rate-limit.js';
import { prioritizedToday, startedToday } from './requests.js';
import { requestRoutes } from './routes-requests.js';
import { updateRoutes } from './routes-updates.js';
import { sendPasswordLink } from './send-link.js';
import { portalCookie, sealPortalSession } from '@domains/access/session.js';
import { clientIp } from '@platform/http/client-ip.js';
import { portalUser } from './http.js';
import { unreadUpdates } from '../deploys/novedades/view.js';

// The request portal's API (#114), on the public listener, in Hono (#235,
// stage 6) — apps/api/http/portal.ts mounts it under /api/portal:
//   POST /login     { email, password }: the session cookie
//   POST /logout
//   GET  /me        who's in, and the apps they can ask in
//   POST /forgot    { email }: a link to change the password, if the account exists
//   POST /link      { token }: whose password a link sets, while it's good
//   POST /password  { token, password }: sets it with the link, and logs in
//   /requests…      the person's requests and their conversation (routes-requests.ts)
//   /updates…       Novedades: the updates that are live, of their apps (routes-updates.ts, #462)
//
// It answers the same to an unknown email and a wrong password, and takes as
// long, so the login doesn't tell which emails have an account; the same for
// a reset asked for an email without one.

const WINDOW_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;
// Failed logins, and the ones being checked: per email, what stops guessing one account's password; per
// IP, what stops trying many.
const loginByEmail = new RateLimit(5, WINDOW_MS);
const loginByIp = new RateLimit(30, WINDOW_MS);
const forgotByEmail = new RateLimit(3, HOUR_MS);
const forgotByIp = new RateLimit(10, HOUR_MS);
const linkByIp = new RateLimit(20, WINDOW_MS);

const TOO_MANY = 'Demasiados intentos. Prueba de nuevo en unos minutos.';
const BAD_LOGIN = 'Correo o contraseña incorrectos.';
const BAD_LINK = 'El enlace venció o ya se usó. Pide uno nuevo desde "¿Olvidaste tu contraseña?".';
const BAD_BODY = 'pedido inválido';
const MAX_BODY = 8 * 1024;

// For the tests, which log in many times.
export function resetPortalLimits(): void {
  for (const limit of [loginByEmail, loginByIp, forgotByEmail, forgotByIp, linkByIp]) limit.reset();
}

function sessionCookie(user: PortalUser, config: PortalConfig): string {
  return portalCookie(
    sealPortalSession({ userId: user.id, version: user.sessionVersion }, config.sessionSecret, config.sessionDays),
    config.sessionDays * 24 * 60 * 60,
  );
}

// Who they are, for their page.
export async function personOverview(user: PortalUser, config: PortalConfig, deps: PortalDeps) {
  const limit = user.dailyLimit ?? config.dailyLimit;
  // Prioritarios (#430): how many they marked today, of how many.
  const apps = grantedApps(user.grants, await deps.entries());
  // Novedades (#462): how many came out since they last looked.
  const updates = await unreadUpdates(user, apps).catch(() => 0);
  return {
    name: user.name,
    email: user.email,
    apps,
    today: { used: await startedToday(user.id), limit, priorityUsed: await prioritizedToday(user.id), priorityLimit: config.priorityDailyLimit },
    mails: mailPrefs(user),
    updates,
  };
}

// Whatever comes that isn't a string counts as an empty one, as the checks
// below expect (an empty email is a failed login, not a 400).
const text = z
  .unknown()
  .optional()
  .transform((value) => (typeof value === 'string' ? value : ''));
// The emails about their requests they want (#461): one switch or more.
export const mailsSchema = z.object({ answer: z.boolean().optional(), updates: z.boolean().optional(), deployed: z.boolean().optional() }).strict();
const json = () => jsonBody(MAX_BODY, BAD_BODY);
const tooMany = (c: Context) => c.json({ error: TOO_MANY }, 429);

// Only POST on the paths below: another method is a 405, not a missing page.
const POSTS = ['/login', '/forgot', '/link', '/password', '/mails'];

export function portalRoutes(config: PortalConfig, deps: PortalDeps) {
  const routes = new Hono<NodeEnv>()
    .onError(onError)
    .notFound((c) => c.json({ error: 'no existe' }, 404))

    .get('/me', async (c) => {
      const user = await portalUser(c.env.incoming, config);
      if (user) return c.json(await personOverview(user, config, deps), 200);
      c.header('Set-Cookie', portalCookie('', 0));
      return c.json({ error: 'sin sesión' }, 401);
    })

    // The emails about their requests they want (#461): one switch or more.
    .post('/mails', json(), body(mailsSchema), async (c) => {
      const user = await portalUser(c.env.incoming, config);
      if (!user) return c.json({ error: 'sin sesión' }, 401);
      const mails = await setMailPrefs(user.id, c.req.valid('json'));
      log.info(
        `portal: ${user.email} eligió sus correos: ${Object.entries(mails)
          .map(([k, v]) => `${k}=${v ? 'sí' : 'no'}`)
          .join(', ')}`,
      );
      return c.json({ mails }, 200);
    })

    .post('/logout', (c) => {
      c.header('Set-Cookie', portalCookie('', 0));
      return c.body(null, 204);
    })

    .post('/login', json(), body(z.object({ email: text, password: text })), async (c) => {
      const { email: given, password } = c.req.valid('json');
      const email = normalizeEmail(given);
      const ip = clientIp(c.env.incoming);
      const attempt: Attempt = [
        [loginByEmail, email],
        [loginByIp, ip],
      ];
      if (!takeAttempt(attempt)) return tooMany(c);

      let user: PortalUser | undefined;
      let ok: boolean;
      try {
        user = email ? await findUserByEmail(email) : undefined;
        ok = user?.passwordHash && !user.disabled ? await verifyPassword(password, user.passwordHash) : (await burnPasswordCheck(password), false);
      } catch (error) {
        // It wasn't checked, so it doesn't count.
        undoAttempt(attempt);
        throw error;
      }

      if (!ok || !user) {
        log.info(`portal: login fallido para ${email || '(sin correo)'} desde ${ip}`);
        return c.json({ error: BAD_LOGIN }, 401);
      }

      loginByEmail.clear(email);
      loginByIp.undo(ip);
      await recordLogin(user.id);
      log.info(`portal: ${user.email} entró`);
      c.header('Set-Cookie', sessionCookie(user, config));
      return c.json(await personOverview(user, config, deps), 200);
    })

    .post('/forgot', json(), body(z.object({ email: text })), async (c) => {
      const email = normalizeEmail(c.req.valid('json').email);
      const ip = clientIp(c.env.incoming);
      if (forgotByIp.blocked(ip) || forgotByEmail.blocked(email)) return tooMany(c);
      forgotByIp.hit(ip);
      forgotByEmail.hit(email);
      const user = email ? await findUserByEmail(email) : undefined;
      // An account still waiting on its invitation gets a new invitation.
      if (user && !user.disabled)
        await sendPasswordLink(user, user.passwordHash ? 'reset' : 'invite', { portalUrl: config.url, entries: await deps.entries(), send: deps.send });
      return c.body(null, 204);
    })

    .post('/link', json(), body(z.object({ token: text })), async (c) => {
      const { token } = c.req.valid('json');
      const ip = clientIp(c.env.incoming);
      if (linkByIp.blocked(ip)) return tooMany(c);
      const user = token ? await userForLink(token) : undefined;
      if (!user?.link) {
        linkByIp.hit(ip);
        return c.json({ error: BAD_LINK }, 404);
      }
      return c.json({ name: user.name, email: user.email, kind: user.link.kind }, 200);
    })

    .post('/password', json(), body(z.object({ token: text, password: z.unknown().optional() })), async (c) => {
      const { token, password } = c.req.valid('json');
      const ip = clientIp(c.env.incoming);
      if (linkByIp.blocked(ip)) return tooMany(c);
      const problem = passwordProblem(password);
      if (problem) return c.json({ error: problem }, 400);
      // The hash is only worked out for a link that's good.
      const pending = token ? await userForLink(token) : undefined;
      const user = pending ? await redeemLink(token, await hashPassword(password as string)) : undefined;
      if (!user) {
        linkByIp.hit(ip);
        return c.json({ error: BAD_LINK }, 404);
      }
      loginByEmail.clear(user.email);
      await recordLogin(user.id);
      log.info(`portal: ${user.email} puso su contraseña`);
      c.header('Set-Cookie', sessionCookie(user, config));
      return c.json(await personOverview(user, config, deps), 200);
    })

    .route('/requests', requestRoutes(config, deps))
    .route('/updates', updateRoutes(config, deps));
  // Outside the chain above, which is the type the client sees: it only
  // calls these with POST.
  routes.on(['GET', 'PUT', 'PATCH', 'DELETE'], POSTS, (c) => c.json({ error: 'método no permitido' }, 405));
  return routes;
}

export type PortalApi = ReturnType<typeof portalRoutes>;

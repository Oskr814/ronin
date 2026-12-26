import { readFile } from 'node:fs/promises';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { config as appConfig } from '@platform/config/config.js';
import { dayIn } from '@platform/config/timezone.js';
import { log } from '@platform/logger.js';
import { body, jsonBody } from '@platform/http/middleware.js';
import type { PersonEnv, PortalApp, PortalConfig, PortalDeps } from './types.js';
import type { PortalUser } from '@domains/access/types.js';
import { advancesOf, type Advance } from './advance.js';
import { grantedApps } from './apps.js';
import { cancelRequest } from './cancel.js';
import { personOf } from './http.js';
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES, parseImages } from './images.js';
import { answerInterview, confirmUnderstood, skipInterview } from './interview.js';
import { launchPortalWorker } from './launch.js';
import { decideRequest } from './prototype.js';
import { canReplyToTeam, replyToTeam } from './team-conversation.js';
import { parsePriority } from './priority.js';
import { summaryView } from './person-view.js';
import { RateLimit } from './rate-limit.js';
import { readableIn } from './similar.js';
import { viewFor } from './similar-view.js';
import {
  activePriority,
  addPersonMessage,
  byPriority,
  prioritizedToday,
  createRequest,
  getRequest,
  listRequestsOf,
  listWithTalksOf,
  requestImagePath,
  RequestError,
  startedToday,
  workingNow,
  TEXT_MAX,
  WORKING,
  type PortalRequest,
} from './requests.js';

// A person's requests in the portal (#114), always behind their session and
// only their own — routes.ts mounts them under /api/portal/requests:
//   GET  /                     their requests, newest first
//   POST /                     { repo, app, text, images? }: a new one; ronin starts reading it
//   GET  /<n>                  one, with its conversation
//   POST /<n>/messages         { text, images? }: their answer, or an adjustment to the prototype
//   POST /<n>/decision         { decision: 'aprobar' | 'rechazar', text?, priority? }: on the prototype on screen;
//                              approving, priority { impact, reason, deadline? } marks it prioritario (#430)
//   POST /<n>/interview        { answers, note?, images? }: the answers to ronin's questions (#225)
//   POST /<n>/skip             to the team without answering them, or without confirming the summary
//   POST /<n>/understood       { ok, text?, images? }: the summary after the interview is right, or what to correct
//   POST /<n>/cancel           while nobody took it (cancel.ts)
//   GET  /<n>/images/<file>    an image of the conversation
// Images travel as data URLs in the JSON, so these bodies can be large.

const MAX_REQUEST_BODY = MAX_IMAGES * Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64 * 1024;

// A text the person wrote, trimmed; anything else counts as none.
const written = (tooLong: string) =>
  z
    .unknown()
    .optional()
    .transform((value) => (typeof value === 'string' ? value.trim() : ''))
    .refine((value) => value.length <= TEXT_MAX, tooLong);
const MESSAGE_TOO_LONG = `El mensaje puede tener hasta ${TEXT_MAX} caracteres.`;

// A message: its text, its images, and at least one of the two.
const messageSchema = z.object({ text: written(MESSAGE_TOO_LONG), images: z.unknown().optional() });
function message(given: z.infer<typeof messageSchema>) {
  const images = parseImages(given.images);
  if (!given.text && !images.length) throw new RequestError('Escribe qué necesitas o adjunta una imagen.');
  return { text: given.text, images };
}

// Written while ronin is at it, in the dashboard (#1467): each one has it read again.
const meanwhile = new RateLimit(10, 60_000);

type Vars = { Variables: { user: PortalUser; apps: PortalApp[]; request: PortalRequest } };

export function requestRoutes(config: PortalConfig, deps: PortalDeps) {
  const launch = deps.launch ?? launchPortalWorker;
  const appOf = (apps: PortalApp[], r: PortalRequest) => apps.find((a) => a.repo === r.repo && a.app === r.app);

  const session = createMiddleware<PersonEnv & Vars>(async (c, next) => {
    const user = await personOf(c.env, config);
    if (!user) return c.json({ error: 'sin sesión' }, 401);
    c.set('user', user);
    c.set('apps', grantedApps(user.grants, await deps.entries()));
    await next();
  });

  // The request in the path, only if it's the person's: someone else's (or
  // a number that isn't one) is as good as missing.
  const own = createMiddleware<PersonEnv & Vars>(async (c, next) => {
    const n = c.req.param('n') ?? '';
    const request = /^\d+$/.test(n) ? await getRequest(Number(n)) : undefined;
    const theirs = request?.userId === c.get('user').id;
    // Another person's, in the dashboard (#1467): to read it, or to be told when it's there.
    const reads = c.req.method === 'GET' || c.req.path.endsWith('/follow');
    const readable = Boolean(deps.inDashboard && request && reads && readableIn(c.get('apps'), request));
    if (!request || !(theirs || readable)) return c.json({ error: 'No existe ese pedido.' }, 404);
    c.set('request', request);
    await next();
  });

  // The request as it is now, as the person sees it.
  const fresh = async (apps: PortalApp[], request: PortalRequest) => viewFor((await getRequest(request.number)) ?? request, request.userId, apps, deps);

  const N = '/:n';
  return new Hono<PersonEnv & Vars>()
    .use('*', session)
    .use(N, own)
    .use(`${N}/*`, own)

    .get('/', async (c) => {
      const apps = c.get('apps');
      // Newest first, the prioritarios still open above (#430).
      const requests = await (deps.inDashboard ? listWithTalksOf : listRequestsOf)(c.get('user').id);
      const advances = deps.inDashboard ? await advancesOf(requests) : new Map<number, Advance>();
      const list = requests.map((r) => ({ r, priority: activePriority(r) ?? null, number: r.number })).sort(byPriority);
      return c.json(
        list.map(({ r }) => summaryView(r, appOf(apps, r), advances.get(r.number))),
        200,
      );
    })

    .post(
      '/',
      jsonBody(MAX_REQUEST_BODY, 'El pedido no llegó bien (¿imágenes muy pesadas?).'),
      body(messageSchema.extend({ repo: z.unknown().optional(), app: z.unknown().optional() })),
      async (c) => {
        const given = c.req.valid('json');
        const user = c.get('user');
        const app = c.get('apps').find((a) => a.repo === given.repo && a.app === given.app);
        if (!app) throw new RequestError('No tienes habilitada esa aplicación.');
        const limit = user.dailyLimit ?? config.dailyLimit;
        if ((await startedToday(user.id)) >= limit)
          return c.json({ error: `Llegaste al tope de ${limit} ${limit === 1 ? 'pedido' : 'pedidos'} por hoy. Mañana puedes enviar más.` }, 429);
        if (deps.inDashboard && (await workingNow(user.id)) >= config.atOnceLimit)
          return c.json({ error: 'Se está trabajando en el máximo de pedidos a la vez. Este se puede enviar cuando termine uno.' }, 429);

        const request = await createRequest({
          userId: user.id,
          repo: app.repo,
          app: app.app,
          ...message(given),
          ...(deps.inDashboard ? { inDashboard: true } : {}),
        });
        log.info(`portal: ${user.email} abrió el pedido P-${request.number} en ${app.repo} · ${app.app}`);
        await launch(request.number);
        return c.json(await fresh(c.get('apps'), request), 200);
      },
    )

    .get(N, async (c) => c.json(await viewFor(c.get('request'), c.get('user').id, c.get('apps'), deps), 200))

    .post(`${N}/messages`, jsonBody(MAX_REQUEST_BODY, 'El mensaje no llegó bien (¿imágenes muy pesadas?).'), body(messageSchema), async (c) => {
      const request = c.get('request');
      const { text, images } = message(c.req.valid('json'));
      // While the team has it, their answer is for the team, not for ronin (#353).
      if (canReplyToTeam(request)) await replyToTeam(request.number, text, images);
      else {
        if (WORKING.includes(request.status)) {
          if (meanwhile.blocked(request.userId)) return c.json({ error: 'Son muchos mensajes seguidos. Se puede volver a intentar en un minuto.' }, 429);
          meanwhile.hit(request.userId);
        }
        await addPersonMessage(request.number, text, images);
        await launch(request.number);
      }
      return c.json(await fresh(c.get('apps'), request), 200);
    })

    .post(
      `${N}/decision`,
      jsonBody(64 * 1024, 'Elige si lo apruebas o no.'),
      body(
        z.object({
          decision: z.enum(['aprobar', 'rechazar'], { error: 'Elige si lo apruebas o no.' }),
          text: written(MESSAGE_TOO_LONG),
          priority: z.unknown().optional(),
        }),
      ),
      async (c) => {
        const request = c.get('request');
        const { decision, text, priority: given } = c.req.valid('json');
        const priority = decision === 'aprobar' ? parsePriority(given, dayIn(new Date(), appConfig.exploreTimezone)) : undefined;
        if (priority) {
          const limit = config.priorityDailyLimit;
          if (limit <= 0) throw new RequestError('Marcar pedidos como prioritarios no está habilitado.');
          if ((await prioritizedToday(c.get('user').id)) >= limit)
            return c.json(
              {
                error: `Ya marcaste ${limit === 1 ? 'un pedido' : `${limit} pedidos`} como prioritario${limit === 1 ? '' : 's'} hoy. Mañana puedes marcar más.`,
              },
              429,
            );
        }
        return c.json(await viewFor(await decideRequest(request.number, decision, text, launch, priority), request.userId, c.get('apps'), deps), 200);
      },
    )

    .post(
      `${N}/interview`,
      jsonBody(MAX_REQUEST_BODY, 'Las respuestas no llegaron bien (¿imágenes muy pesadas?).'),
      body(
        z.object({
          answers: z.unknown().optional(),
          note: written(`Lo que agregaste puede tener hasta ${TEXT_MAX} caracteres.`),
          images: z.unknown().optional(),
        }),
      ),
      async (c) => {
        const request = c.get('request');
        const { answers, note, images } = c.req.valid('json');
        await answerInterview(request.number, { answers, note, images: parseImages(images) }, launch);
        return c.json(await fresh(c.get('apps'), request), 200);
      },
    )

    .post(`${N}/skip`, async (c) => {
      const request = c.get('request');
      await skipInterview(request.number, launch);
      return c.json(await fresh(c.get('apps'), request), 200);
    })

    .post(
      `${N}/understood`,
      jsonBody(MAX_REQUEST_BODY, 'Elige si está bien o qué corregir.'),
      body(
        z.object({
          ok: z.boolean({ error: 'Elige si está bien o qué corregir.' }),
          text: written(MESSAGE_TOO_LONG),
          images: z.unknown().optional(),
        }),
      ),
      async (c) => {
        const request = c.get('request');
        const { ok, text, images } = c.req.valid('json');
        await confirmUnderstood(request.number, ok, text, ok ? [] : parseImages(images), launch);
        return c.json(await fresh(c.get('apps'), request), 200);
      },
    )

    .post(`${N}/cancel`, async (c) => {
      const request = c.get('request');
      return c.json(await viewFor(await cancelRequest(request.number, deps.entries), request.userId, c.get('apps'), deps), 200);
    })

    .get(`${N}/images/:file{[\\w.-]+}`, async (c) => {
      const request = c.get('request');
      const file = c.req.param('file');
      if (!request.messages.some((m) => m.images.includes(file))) return c.json({ error: 'No existe.' }, 404);
      const ext = file.split('.').pop() as keyof typeof IMAGE_TYPES;
      return c.body(await readFile(requestImagePath(request.number, file)), 200, {
        'Content-Type': IMAGE_TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': 'private, max-age=86400',
        'Content-Disposition': 'inline',
      });
    });
}

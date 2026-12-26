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
import { grantedApps } from './apps.js';
import { cancelRequest } from './cancel.js';
import { personOf } from './http.js';
import { personHistory } from './person-history.js';
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES, parseImages } from './images.js';
import { answerInterview, confirmUnderstood, MAX_CORRECTIONS, MAX_ROUNDS, skipInterview } from './interview.js';
import { launchPortalWorker } from './launch.js';
import { decideRequest } from './prototype.js';
import { canReplyToTeam, replyToTeam } from './team-conversation.js';
import { parsePriority } from './priority.js';
import {
  activePriority,
  addPersonMessage,
  byPriority,
  changingLive,
  pageOf,
  pointedAt,
  CANCELLABLE,
  prioritizedToday,
  createRequest,
  getRequest,
  listRequestsOf,
  MAX_PROTOTYPES,
  roundsSinceRedirect,
  requestImagePath,
  RequestError,
  startedToday,
  TEXT_MAX,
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

function expiredHow(r: PortalRequest): 'unanswered' | 'answered' | null {
  if (r.status !== 'cancelled') return null;
  const e = r.events?.filter((x) => x.kind === 'expired').at(-1);
  return e?.kind === 'expired' ? (e.answered ? 'answered' : 'unanswered') : null;
}

// What the person sees of a request: never the team's technical summary,
// the prototype's instruction or its diff.
function personView(r: PortalRequest, app: PortalApp | undefined) {
  return {
    number: r.number,
    title: r.title,
    repo: r.repo,
    app: r.app,
    appName: app ? `${app.org} · ${app.name}` : r.app,
    status: r.status,
    // What it turned out to be, once read: its steps change with it (#1467).
    kind: r.bug ? ('error' as const) : (r.verdict?.kind ?? null),
    // Whether it offers "Cancelar": for the team's, the server still checks
    // no one assigned its issue.
    cancellable: CANCELLABLE.includes(r.status),
    // Cancelled on its own (#404): nobody answered, or nothing was left to do.
    expired: expiredHow(r),
    // Whether they can answer the team now (#353): the team has it and wrote to them.
    replyToTeam: canReplyToTeam(r),
    // Approved as prioritario (#430): why, and whether the team took it away.
    priority: r.priority
      ? {
          impact: r.priority.impact,
          ...(r.priority.deadline ? { deadline: r.priority.deadline } : {}),
          reason: r.priority.reason,
          removed: Boolean(r.priority.removed),
        }
      : null,
    // It goes first in their list.
    prioritized: Boolean(activePriority(r)),
    // Adjustments the person may still ask for on the proposal.
    adjustmentsLeft: Math.max(0, MAX_PROTOTYPES - roundsSinceRedirect(r)),
    // The proposal on screen is in words only, without a prototype (#409).
    worded: r.verdict?.kind === 'minor' && r.verdict.prototype === false,
    // The interview (#225): the round on screen, of how many, and the
    // corrections to the summary still allowed.
    interview: { round: r.interview?.rounds ?? 0, rounds: MAX_ROUNDS, correctionsLeft: Math.max(0, MAX_CORRECTIONS - (r.interview?.corrections ?? 0)) },
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    // The page of the prototype on screen (#1467), and whether it's changing.
    prototype: pageOf(r),
    changing: changingLive(r),
    history: personHistory(r),
    messages: r.messages.map((m) => ({
      id: m.id,
      // The team signs as one: who of them wrote stays in the tablero.
      from: m.from,
      ...(m.to ? { to: m.to } : {}),
      text: m.text,
      at: m.at,
      images: m.images.map((file) => `/api/portal/requests/${r.number}/images/${file}`),
      ...(m.captions ? { captions: m.captions } : {}),
      ...(m.questions ? { questions: m.questions } : {}),
      ...(m.answers ? { answers: m.answers } : {}),
      ...(m.understood ? { understood: m.understood } : {}),
      ...(m.skipped ? { skipped: true } : {}),
      ...(m.confirmed ? { confirmed: true } : {}),
      ...(m.correction ? { correction: true } : {}),
      ...(m.live ? { live: { ...(m.live.pick ? { on: pointedAt(m.live.pick) } : {}), ...(m.live.version ? { version: m.live.version } : {}) } } : {}),
    })),
  };
}

function summaryView(r: PortalRequest, app: PortalApp | undefined) {
  const { messages, history: _history, ...rest } = personView(r, app);
  return { ...rest, messages: messages.length };
}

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
    if (!request || request.userId !== c.get('user').id) return c.json({ error: 'No existe ese pedido.' }, 404);
    c.set('request', request);
    await next();
  });

  // The request as it is now, as the person sees it.
  const fresh = async (apps: PortalApp[], request: PortalRequest) => personView((await getRequest(request.number)) ?? request, appOf(apps, request));

  const N = '/:n';
  return new Hono<PersonEnv & Vars>()
    .use('*', session)
    .use(N, own)
    .use(`${N}/*`, own)

    .get('/', async (c) => {
      const apps = c.get('apps');
      // Newest first, the prioritarios still open above (#430).
      const list = (await listRequestsOf(c.get('user').id)).map((r) => ({ r, priority: activePriority(r) ?? null, number: r.number })).sort(byPriority);
      return c.json(
        list.map(({ r }) => summaryView(r, appOf(apps, r))),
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

    .get(N, (c) => c.json(personView(c.get('request'), appOf(c.get('apps'), c.get('request'))), 200))

    .post(`${N}/messages`, jsonBody(MAX_REQUEST_BODY, 'El mensaje no llegó bien (¿imágenes muy pesadas?).'), body(messageSchema), async (c) => {
      const request = c.get('request');
      const { text, images } = message(c.req.valid('json'));
      // While the team has it, their answer is for the team, not for ronin (#353).
      if (canReplyToTeam(request)) await replyToTeam(request.number, text, images);
      else {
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
        return c.json(personView(await decideRequest(request.number, decision, text, launch, priority), appOf(c.get('apps'), request)), 200);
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
      return c.json(personView(await cancelRequest(request.number, deps.entries), appOf(c.get('apps'), request)), 200);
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

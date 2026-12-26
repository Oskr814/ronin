import { Hono, type Context } from 'hono';
import { eventHub } from '@platform/events/bus.js';
import { RateLimit } from '@domains/portal/rate-limit.js';
import { requestPage } from '@domains/portal/board.js';
import { askLive, LIVE_EVENT } from '@domains/portal/fast-prototype/live.js';
import { changingLive, getRequest, pageOf, pointedAt } from '@domains/portal/requests.js';
import type { PersonEnv, PortalRequest } from '@domains/portal/types.js';
import type { ChatMessageView } from './dashboard/chat/types.js';
import { liveEvents, livePage, pickOf, type ProtoChatView } from './live-page.js';

// «Editar en vivo» the prototype of a request (#1467), for the person who
// asked it — asker.ts mounts it under /api/portal/requests:
//   GET  /<n>/prototypes/<round>/live          the page, with the chat over it
//   GET  /<n>/prototypes/<round>/live/state    what the chat shows: the request's conversation
//   GET  /<n>/prototypes/<round>/live/events   the same, every time it changes (SSE)
//   POST /<n>/prototypes/<round>/live/ask      { text, pick? } a change of the prototype
// Another person's request answers as one that doesn't exist.

const missing = { error: 'no existe ese prototipo' };
const ME = 'persona';
const TEAM = 'Equipo de desarrollo';
// A change each few seconds at most: each one is a turn of an agent.
const asks = new RateLimit(10, 60_000);

async function owned(c: Context<PersonEnv>): Promise<{ request: PortalRequest; round: number } | null> {
  const n = c.req.param('n') ?? '';
  const round = Number(c.req.param('round'));
  const request = /^\d+$/.test(n) ? await getRequest(Number(n)) : undefined;
  if (!request || request.userId !== c.env.person!.id) return null;

  return request.prototypes?.some((p) => p.round === round && p.html) ? { request, round } : null;
}

function messageOf(r: PortalRequest, m: PortalRequest['messages'][number], name: string, changing: boolean): ChatMessageView {
  const agent = m.from === 'ronin';
  const answers = (m.answers ?? []).map((a) => `${a.question}: ${a.unsure ? 'sin responder' : a.answer}`);
  const waits = m.live?.status === 'queued' || m.live?.status === 'working';

  return {
    id: String(m.id),
    n: 0,
    author: m.from === 'team' ? TEAM : m.from === 'person' ? name : 'ronin',
    login: agent ? null : m.from === 'team' ? TEAM : ME,
    fromAgent: agent,
    at: m.at,
    text: [...answers, m.text].filter(Boolean).join('\n'),
    status: waits && changing ? (m.live!.status === 'queued' ? 'queued' : 'taken') : 'done',
    replyTo: null,
    ...(m.live?.pick ? { refs: [{ kind: 'prototype' as const, n: m.live.round, element: { label: pointedAt(m.live.pick) } }] } : {}),
    ...(m.live?.version ? { note: `Prototipo · v${m.live.version}` } : {}),
  };
}

function viewOf(r: PortalRequest, round: number, name: string): ProtoChatView {
  const page = pageOf(r);
  const current = page?.round === round;
  const working = changingLive(r);

  return {
    messages: r.messages.filter((m) => m.text || m.answers).map((m) => messageOf(r, m, name, working)),
    actions: [],
    more: false,
    me: ME,
    edits: Boolean(current && page.edits),
    closed: !current || r.status !== 'proposed',
    working,
    proto: { n: round, request: r.number, version: r.prototypes!.find((p) => p.round === round)!.version ?? 1 },
  };
}

export function askerLiveRoutes(hub: () => ReturnType<typeof eventHub> = eventHub) {
  return new Hono<PersonEnv>()
    .get('/:n/prototypes/:round/live', async (c) => {
      const got = await owned(c);
      const page = got && (await requestPage(got.request, got.round));
      if (!page) return c.json(missing, 404);

      return livePage(c, { ...page, api: `/api/portal/requests/${got.request.number}/prototypes/${got.round}/live` });
    })
    .get('/:n/prototypes/:round/live/state', async (c) => {
      const got = await owned(c);
      if (!got) return c.json(missing, 404);
      c.header('Cache-Control', 'no-store');

      return c.json(viewOf(got.request, got.round, c.env.person!.name));
    })
    .get('/:n/prototypes/:round/live/events', async (c) => {
      const got = await owned(c);
      const live = hub();
      if (!got || !live) return c.json(missing, 404);
      const n = got.request.number;

      return liveEvents(c, live, {
        concerns: (event) => event.type === LIVE_EVENT && event.request === n,
        view: async () => {
          const now = await getRequest(n);

          return now ? viewOf(now, got.round, c.env.person!.name) : null;
        },
        // Decided on in another tab, nothing says it.
        refresh: true,
      });
    })
    .post('/:n/prototypes/:round/live/ask', async (c) => {
      const got = await owned(c);
      if (!got) return c.json(missing, 404);
      const { id } = c.env.person!;
      if (asks.blocked(id)) return c.json({ error: 'Son muchos cambios seguidos. Se puede volver a intentar en un minuto.' }, 429);
      asks.hit(id);
      const body = (await c.req.json().catch(() => ({}))) as { text?: unknown; pick?: unknown } | null;
      const text = typeof body?.text === 'string' ? body.text : '';
      const asked = await askLive(got.request.number, { round: got.round, text, pick: pickOf(body?.pick) });

      return c.json(viewOf(asked, got.round, c.env.person!.name));
    });
}

import { Hono, type Context } from 'hono';
import { getDb, type Db } from '@platform/db/db.js';
import { eventHub, type LiveEvent } from '@platform/events/bus.js';
import { log } from '@platform/logger.js';
import { sees } from '@domains/access/access.js';
import { can } from '@domains/access/team.js';
import { refusal } from '@domains/access/visible.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { CHAT_ACTION_EVENT } from '@domains/chat/actions/store.js';
import { CHAT_EVENT } from '@domains/chat/constants.js';
import { wake } from '@domains/spec/lifecycle.js';
import { addAsk, listAsks } from '@domains/spec/prototype-asks.js';
import { getPrototype } from '@domains/spec/prototypes.js';
import { getSession, SPEC_EVENT, type SpecSession } from '@domains/spec/store.js';
import { conversationOf } from '@domains/spec/talk.js';
import type { SpecPrototype } from '@domains/spec/types.js';
import { liveEvents, livePage, pickOf, type ProtoChatView } from '../live-page.js';
import { talkOf } from './chat/view.js';
import { joined } from './spec/thread.js';

// «Ajustar en vivo» a spec's prototype (#931), under /api/spec/<id>/prototypes/<n>/live:
//   GET  …/live          the prototype's page, with the chat of src/apps/live over it
//   GET  …/live/state    what the chat shows: the issue's conversation, the dashboard's own
//   GET  …/live/events   the same, every time it changes (SSE)
//   POST …/live/ask      { text, pick? } a change: the spec's process makes it
// The page and its stream: ../live-page.ts.

const MAX_TEXT = 4000;

type Ref = { db: Db; session: SpecSession; prototype: SpecPrototype };

async function found(c: Context<DashboardEnv>): Promise<Ref | null> {
  const db = getDb();
  const session = await getSession(db, c.req.param('id') ?? '');
  if (!session || !sees(c.env.access, session.repo)) return null;
  const prototype = await getPrototype(db, session.id, Number(c.req.param('n')));

  return prototype?.html ? { db, session, prototype } : null;
}

async function liveView(db: Db, session: SpecSession, prototype: SpecPrototype, login: string, writes: boolean): Promise<ProtoChatView> {
  const closed = session.status === 'closed';
  const conversation = await conversationOf(db, session);
  const [talk, asks] = await Promise.all([talkOf(db, conversation, login).then((t) => joined(db, t, session)), listAsks(db, session.id)]);

  return {
    ...talk,
    me: login,
    edits: writes && !closed,
    closed,
    working: asks.some((a) => a.status === 'working'),
    proto: { n: prototype.n, issue: session.issueKey, version: prototype.version },
  };
}

// What changes the conversation: the spec's side says its session; the chat's, the issue.
const concerns = (event: LiveEvent, session: SpecSession): boolean =>
  (event.type === SPEC_EVENT && event.session === session.id) ||
  ((event.type === CHAT_EVENT || event.type === CHAT_ACTION_EVENT) && Array.isArray(event.items) && event.items.includes(session.item));

export function specLiveRoutes(hub: () => ReturnType<typeof eventHub> = eventHub) {
  return new Hono<DashboardEnv>()
    .get('/:id/prototypes/:n/live', async (c) => {
      const got = await found(c);
      if (!got) return c.json({ error: 'no existe ese prototipo' }, 404);

      return livePage(c, {
        html: got.prototype.html!,
        version: got.prototype.version,
        api: `/api/spec/${got.session.id}/prototypes/${got.prototype.n}/live`,
      });
    })
    .get('/:id/prototypes/:n/live/state', async (c) => {
      const got = await found(c);
      if (!got) return c.json({ error: 'no existe ese prototipo' }, 404);
      c.header('Cache-Control', 'no-store');

      return c.json(await liveView(got.db, got.session, got.prototype, c.env.session.login, can(c.env.access, got.session.repo, 'acciones')));
    })
    .get('/:id/prototypes/:n/live/events', async (c) => {
      const got = await found(c);
      const live = hub();
      if (!got || !live) return c.json({ error: 'no existe ese prototipo' }, 404);
      const { db, session } = got;
      const n = got.prototype.n;
      const login = c.env.session.login;
      const writes = can(c.env.access, session.repo, 'acciones');

      return liveEvents(c, live, {
        concerns: (event) => concerns(event, session),
        view: async () => {
          const [now, prototype] = await Promise.all([getSession(db, session.id), getPrototype(db, session.id, n)]);

          return now && prototype ? liveView(db, now, prototype, login, writes) : null;
        },
      });
    })
    .post('/:id/prototypes/:n/live/ask', async (c) => {
      const got = await found(c);
      if (!got) return c.json({ error: 'no existe ese prototipo' }, 404);
      const { db, session, prototype } = got;
      const refused = refusal(c, c.env.access, session.repo, 'acciones');
      if (refused) return refused;
      if (session.status === 'closed') return c.json({ error: 'Este spec ya terminó.' }, 409);
      const body = (await c.req.json().catch(() => ({}))) as { text?: unknown; pick?: unknown };
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text) return c.json({ error: 'Falta el cambio.' }, 400);
      if (text.length > MAX_TEXT) return c.json({ error: 'El cambio es demasiado largo.' }, 400);
      const pick = pickOf(body.pick);

      await addAsk(db, session, { n: prototype.n, author: c.env.session.login, text, pick });
      // Its process may have ended: it comes back for it.
      await wake(db, session);
      log.info(`tablero: ${c.env.session.login} ajustó en vivo el prototipo ${prototype.n} del spec de ${session.issueKey}`);

      return c.json(await liveView(db, session, prototype, c.env.session.login, true));
    });
}

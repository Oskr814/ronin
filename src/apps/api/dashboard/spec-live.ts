import { Hono, type Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { randomBytes } from 'node:crypto';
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
import { addAsk, listAsks, type AskPick } from '@domains/spec/prototype-asks.js';
import { getPrototype } from '@domains/spec/prototypes.js';
import { getSession, SPEC_EVENT, type SpecSession } from '@domains/spec/store.js';
import { conversationOf } from '@domains/spec/talk.js';
import type { SpecPrototype } from '@domains/spec/types.js';
import { talkOf, type Talk } from './chat/view.js';
import { joined } from './spec/thread.js';

// «Ajustar en vivo» a spec's prototype (#931), under /api/spec/<id>/prototypes/<n>/live:
//   GET  …/live          the prototype's page, with the chat of src/apps/live over it
//   GET  …/live/state    what the chat shows: the issue's conversation, the dashboard's own
//   GET  …/live/events   the same, every time it changes (SSE)
//   POST …/live/ask      { text, pick? } a change: the spec's process makes it
// The page is the prototype's HTML on the dashboard's origin: its own scripts
// never run (only the chat's loader, by its nonce), and it reaches nothing
// outside.

const MAX_TEXT = 4000;
const HEARTBEAT_MS = 15_000;

type Ref = { db: Db; session: SpecSession; prototype: SpecPrototype };

async function found(c: Context<DashboardEnv>): Promise<Ref | null> {
  const db = getDb();
  const session = await getSession(db, c.req.param('id') ?? '');
  if (!session || !sees(c.env.access, session.repo)) return null;
  const prototype = await getPrototype(db, session.id, Number(c.req.param('n')));

  return prototype?.html ? { db, session, prototype } : null;
}

// What the chat reads: the issue's conversation, the chat's, the spec's and
// what was asked of its prototypes, and this prototype's.
export interface ProtoChatView extends Talk {
  // Who looks: their messages go on the right.
  me: string;
  // They may ask for changes: the spec goes on, and they may write in its repo.
  edits: boolean;
  // The spec ended: the prototype stays as it is.
  closed: boolean;
  // A change is being made, to any of the spec's prototypes: the next one waits for it.
  working: boolean;
  proto: { n: number; issue: string; version: number };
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

// The prototype's HTML with the chat's loader at its end.
function livePage(html: string, api: string, version: number, nonce: string): string {
  const tag = `<script nonce="${nonce}" src="/__ronin/loader.js" data-api="${api}" data-version="${version}" defer></script>`;
  const at = html.search(/<\/body>/i);

  return at === -1 ? `${html}${tag}` : `${html.slice(0, at)}${tag}${html.slice(at)}`;
}

export function specLiveRoutes(hub: () => ReturnType<typeof eventHub> = eventHub) {
  return new Hono<DashboardEnv>()
    .get('/:id/prototypes/:n/live', async (c) => {
      const got = await found(c);
      if (!got) return c.json({ error: 'no existe ese prototipo' }, 404);
      const nonce = randomBytes(16).toString('base64');
      const api = `/api/spec/${got.session.id}/prototypes/${got.prototype.n}/live`;

      return c.body(livePage(got.prototype.html!, api, got.prototype.version, nonce), 200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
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
      c.header('Cache-Control', 'no-store');

      return streamSSE(c, async (stream) => {
        let dirty = true;
        let wakeUp: (() => void) | null = null;
        let open = true;
        const unsubscribe = live.subscribe((event) => {
          if (!concerns(event, session)) return;
          dirty = true;
          wakeUp?.();
        });
        stream.onAbort(() => {
          open = false;
          wakeUp?.();
        });
        try {
          while (open) {
            if (dirty) {
              dirty = false;
              const [now, prototype] = await Promise.all([getSession(db, session.id), getPrototype(db, session.id, n)]);
              if (!now || !prototype) return;
              await stream.writeSSE({ data: JSON.stringify(await liveView(db, now, prototype, login, writes)) });
              continue;
            }
            await new Promise<void>((resolve) => {
              const timer = setTimeout(resolve, HEARTBEAT_MS);
              wakeUp = () => {
                clearTimeout(timer);
                resolve();
              };
            });
            wakeUp = null;
            if (open && !dirty) await stream.write(': sigue\n\n');
          }
        } finally {
          unsubscribe();
        }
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

function pickOf(raw: unknown): AskPick | null {
  if (!raw || typeof raw !== 'object') return null;
  const { label, selector } = raw as { label?: unknown; selector?: unknown };
  if (typeof label !== 'string' || !label.trim()) return null;

  return { label: label.slice(0, 200), ...(typeof selector === 'string' && selector ? { selector: selector.slice(0, 300) } : {}) };
}

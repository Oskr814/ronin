import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL } from '@domains/access/visible.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { getChatAction } from '@domains/chat/actions/store.js';
import { stopAnswer } from '@domains/chat/lifecycle.js';
import { specIssueOf } from '@domains/chat/spec.js';
import { markRead } from '@domains/chat/store.js';
import { previewOwner } from '@domains/previews/live-edit/launch.js';
import type { LiveSession } from '@domains/previews/live-edit/types.js';
import { ensureCompanion } from '@domains/review/companion/launch.js';
import { askChangeAction, ChangeRefused, changeRefusal, pendingChanges } from '@domains/review/companion/changes-store.js';
import { lastSessionOf, type SpecSession } from '@domains/spec/store.js';
import type { Wake } from './items/types.js';
import { limited, readForm } from './form.js';
import { personFrom } from './chat/actions/check.js';
import { cancelChatAction, confirmChatAction, type Answered } from './chat/actions/confirm.js';
import type { ChatPlace } from './chat/place.js';
import { MISSING, send } from './chat/send.js';
import type { ChatView } from './chat/types.js';
import { viewOf } from './chat/view.js';
import { itemViewed, type Viewer } from './chat/viewed.js';
import { joined } from './spec/thread.js';

// The chat over a preview (#1084), from its process (live-edit/proxy.ts) on
// behalf of who entered it: the conversation of the issue and its PR, the
// dashboard's own, and nothing else. apps/api/http/live-relay.ts checks the
// process's key and who it asks for; here it's the same as /api/chat, with
// the item fixed:
//   GET  /chat                         the conversation, with its issue's spec in its place, and the preview's part (LivePart)
//   POST /chat/messages                { clientId, text, mode, refs } a message, in it
//   POST /chat/<id>/stop | read        as in /api/chat, only in its conversation
//   POST /chat/actions/<id>/confirm | cancel  a card of the preview's (PREVIEW_CARDS); the rest, in the dashboard
//   POST /changes/<send|discard>       the changes not sent, as Archivos does

export type LiveRelayEnv = { Bindings: DashboardEnv['Bindings'] & { live: LiveSession } };

// What the preview confirms itself: what's about it. A card that leaves it
// (approve, merge, reply) is confirmed in the dashboard: the preview's page
// runs the PR's code, on the chat's own origin.
export const PREVIEW_CARDS = new Set(['preview', 'preview-stop']);

// What the preview's chat shows beyond the dashboard's.
export interface LivePart {
  item: string;
  // Who looks: their messages go on the right.
  me: string;
  // Who brought the preview up: only they change the app from here (#1084).
  // Null for a preview that doesn't say: as in the dashboard, then.
  owner: string | null;
  // Who looks may change the app from here (Cambiar).
  edits: boolean;
  // Why not, when they could write: someone else has changes not sent.
  held: string | null;
  // The changes not sent and whose they are.
  unsent: { count: number; by: string | null };
  // The cards confirmed from the preview (PREVIEW_CARDS); the rest, in the dashboard.
  cards: string[];
  // The PR in the dashboard: its cards, its Archivos. Null without the dashboard's address.
  dashboard: string | null;
}

export type LiveChatView = ChatView & { live: LivePart };

const NOT_THERE = { error: MISSING } as const;
const MAX_BODY = 1024;

const itemOf = (live: LiveSession) => `${live.repo}#${live.prNumber}`;

const viewer = (c: Context<LiveRelayEnv>): Viewer => ({ access: c.env.access, login: c.env.session.login });

// Whether `login` may change the app from the preview: the one who brought
// it up (both logins of ronin's), or anyone when the preview doesn't say.
function ownsPreview(live: LiveSession, login: string): boolean {
  const owner = previewOwner(live);

  return owner === null || owner.toLowerCase() === login.toLowerCase();
}

export const notOwner = (owner: string) => `La preview es de ${owner}: desde aquí, solo esa persona pide cambios.`;

// The conversations its chat is made of: one once anybody wrote in it, or a spec's and its parts' (#1209).
async function conversationsOf(c: Context<LiveRelayEnv>, db: Db): Promise<string[]> {
  const what = await itemViewed(viewer(c), db, itemOf(c.env.live));

  return what?.thread?.conversations.map((one) => one.id) ?? (what?.conversation ? [what.conversation.id] : []);
}

async function livePart(db: Db, live: LiveSession, login: string, view: ChatView): Promise<LivePart> {
  const pending = await pendingChanges(db, live.repo, live.prNumber);
  const held = view.canWrite ? await changeRefusal(db, live.repo, live.prNumber, login) : null;

  return {
    item: itemOf(live),
    me: login,
    owner: previewOwner(live),
    edits: ownsPreview(live, login) && view.canWrite && view.options.change.allowed && held === null,
    held,
    unsent: { count: pending.length, by: pending[0]?.askedBy ?? null },
    cards: [...PREVIEW_CARDS],
    dashboard: config.dashboard?.url ? `${config.dashboard.url.replace(/\/$/, '')}/${live.repo}/pull/${live.prNumber}` : null,
  };
}

// The last spec of the conversation's issue, as its page shows it: what was
// said in it is the same conversation.
async function specOf(db: Db, repo: string, place: ChatPlace): Promise<SpecSession | null> {
  const issue = place.kind === 'issue' ? place.item : place.related[0];
  const name = issue !== undefined ? specIssueOf(issue, repo) : null;

  return name !== null ? lastSessionOf(db, repo, name) : null;
}

const card = (c: Context<LiveRelayEnv>, { status, view, error }: Answered) => c.json({ ...view, ...(error ? { error } : {}) }, status);

export function liveRelayRoutes({ wake }: { wake?: Wake } = {}) {
  // A card of this conversation, of the preview's; the reason, if not.
  const previewCard = async (c: Context<LiveRelayEnv>): Promise<string | null> => {
    const db = getDb();
    const action = await getChatAction(db, c.req.param('id') ?? '');
    if (!action || !(await conversationsOf(c, db)).includes(action.conversationId)) return MISSING;

    return PREVIEW_CARDS.has(action.action) ? null : 'Esta tarjeta se confirma en el tablero.';
  };

  return new Hono<LiveRelayEnv>()
    .onError(onError)
    .get('/chat', async (c) => {
      const db = getDb();
      const what = await itemViewed(viewer(c), db, itemOf(c.env.live));
      if (!what) return c.json(NOT_THERE, 404);

      const view = await viewOf(db, what, c.env.session.login, c.env.access);
      // With parts (#1209), what was said in the spec is folded: in the dashboard.
      const talk = await joined(db, view, what.thread ? null : await specOf(db, c.env.live.repo, what.place));
      const shown: LiveChatView = { ...view, ...talk, live: await livePart(db, c.env.live, c.env.session.login, view) };

      return c.json(shown, 200);
    })
    .post('/chat/messages', limited, async (c) => {
      const form = await readForm(c);
      // Only its conversation: the item is the preview's, whatever came.
      const { conversation: _, ...fields } = form.fields;
      if (fields.mode === 'change') {
        if (!ownsPreview(c.env.live, c.env.session.login)) throw new DomainError(notOwner(previewOwner(c.env.live)!), { status: 409 });

        const held = await changeRefusal(getDb(), c.env.live.repo, c.env.live.prNumber, c.env.session.login);
        if (held) throw new DomainError(`${held}.`, { status: 409 });
      }

      return c.json(await send(viewer(c), null, { ...form, fields: { ...fields, item: itemOf(c.env.live) } }), 201);
    })
    .post('/chat/actions/:id/confirm', onlyJson, async (c) => {
      const refused = await previewCard(c);
      if (refused) return c.json({ error: refused }, refused === MISSING ? 404 : 403);

      return card(c, await confirmChatAction(personFrom(c.env.session, c.env.access), c.req.param('id'), wake));
    })
    .post('/chat/actions/:id/cancel', onlyJson, async (c) => {
      const refused = await previewCard(c);
      if (refused) return c.json({ error: refused }, refused === MISSING ? 404 : 403);

      return card(c, await cancelChatAction(personFrom(c.env.session, c.env.access), c.req.param('id')));
    })
    .post('/chat/:id/stop', onlyJson, async (c) => {
      const db = getDb();
      const what = await itemViewed(viewer(c), db, itemOf(c.env.live));
      if (!what?.conversation || what.conversation.id !== c.req.param('id')) return c.json(NOT_THERE, 404);
      await stopAnswer(db, what.conversation, c.env.session.login);

      return c.json({ ok: true }, 200);
    })
    .post(
      '/chat/:id/read',
      onlyJson,
      jsonBody(MAX_BODY, 'falta hasta dónde se leyó'),
      body(z.object({ n: z.number().int().min(0).max(999_999_999) })),
      async (c) => {
        const db = getDb();
        const what = await itemViewed(viewer(c), db, itemOf(c.env.live));
        if (!what?.conversation || what.conversation.id !== c.req.param('id')) return c.json(NOT_THERE, 404);
        await markRead(db, what.conversation, c.env.session.login, c.req.valid('json').n);

        return c.json({ ok: true }, 200);
      },
    )
    .post('/changes/:action{send|discard}', onlyJson, async (c) => {
      const { repo, prNumber } = c.env.live;
      if (!can(c.env.access, repo, 'acciones')) return c.json({ error: PERM_REFUSAL.acciones }, 403);

      const action = c.req.param('action') as 'send' | 'discard';
      try {
        await askChangeAction(getDb(), repo, prNumber, action, c.env.session.login, action === 'send' ? { how: { each: true } } : {});
      } catch (error) {
        if (error instanceof ChangeRefused) return c.json({ error: `${error.message[0]!.toUpperCase()}${error.message.slice(1)}.` }, 409);
        throw error;
      }
      await ensureCompanion(getDb(), { repo, pr: prNumber });

      return c.json({ ok: true }, 202);
    });
}

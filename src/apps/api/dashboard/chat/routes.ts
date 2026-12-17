import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getDb, type Db } from '@platform/db/db.js';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { sees } from '@domains/access/access.js';
import { visibleRepos } from '@domains/access/visible.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { findConversation, getConversation, listHistory, markRead } from '@domains/chat/store.js';
import type { Conversation } from '@domains/chat/types.js';
import { itemRef } from '@apps/api/dashboard/items/service.js';
import { placeOf } from './place.js';
import type { ChatHistory } from './types.js';
import { viewOf, type Viewed } from './view.js';

// The dashboard's chat with ronin (#1079), under /api/chat:
//   GET  /api/chat?item=<id>            the item's conversation; one nobody wrote in yet, empty
//   GET  /api/chat?conversation=<id>    a conversation by its id
//   GET  /api/chat                      a new one in the workspace, empty
//        &before=<n>                    the messages before that one
//   GET  /api/chat/history?before=<id>  the person's own in the workspace, the last used first
//   POST /api/chat/<id>/read            { n } the person read up to there
// An item's is read by who sees its repo; a workspace's, by whose it is and
// nobody else, admins included: to anyone else it isn't there.

const MISSING = { error: 'no existe esa conversación' } as const;
const MAX_BODY = 1024;

const positive = (value: string | undefined): number | undefined => (value !== undefined && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : undefined);

// The conversation, when whoever asks may see it.
async function seen(c: Context<DashboardEnv>, id: string): Promise<{ db: Db; conversation: Conversation } | null> {
  const db = getDb();
  const conversation = await getConversation(db, id);

  return conversation && readable(c, conversation) ? { db, conversation } : null;
}

// Its own person, while they still see the repo it's about; an item's, who sees its repo.
function readable(c: Context<DashboardEnv>, conversation: Conversation): boolean {
  if (conversation.owner !== null && conversation.owner !== c.env.session.login) return false;

  return conversation.repo === null || sees(c.env.access, conversation.repo);
}

async function itemViewed(c: Context<DashboardEnv>, db: Db, id: string): Promise<Viewed | null> {
  const found = await itemRef(c.env.access, id);
  if (!found) return null;

  const place = placeOf(found.entry.productRepo, found.ref, found.gh);
  const conversation = await findConversation(db, place);
  if (conversation && !readable(c, conversation)) return null;

  return { conversation, kind: 'item', entry: found.entry, branch: place.branch, change: place.kind === 'change' };
}

// A conversation by its id: an item's, as its item shows it.
async function viewed(c: Context<DashboardEnv>, conversation: Conversation): Promise<Viewed> {
  const entries = await visibleRepos(c.env.access);
  const entry = entries.find((e) => e.productRepo === conversation.repo) ?? (conversation.repo === null ? entries[0] : undefined) ?? null;
  const base: Viewed = { conversation, kind: conversation.kind, entry, branch: null, change: false };

  // The half with an open branch says which.
  for (const item of conversation.items) {
    const found = await itemRef(c.env.access, item);
    if (!found) continue;
    const place = placeOf(found.entry.productRepo, found.ref, found.gh);
    base.change = place.kind === 'change';
    if (place.branch !== null) return { ...base, branch: place.branch };
  }

  return base;
}

async function asked(c: Context<DashboardEnv>, db: Db): Promise<Viewed | null> {
  const item = c.req.query('item');
  if (item !== undefined) return itemViewed(c, db, item);

  const id = c.req.query('conversation');
  if (id !== undefined) {
    const got = await seen(c, id);

    return got && viewed(c, got.conversation);
  }

  const entry = (await visibleRepos(c.env.access))[0] ?? null;

  return { conversation: null, kind: 'workspace', entry, branch: null, change: false };
}

export function chatRoutes() {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .get('/', async (c) => {
      const db = getDb();
      const what = await asked(c, db);
      if (!what) return c.json(MISSING, 404);

      return c.json(await viewOf(db, what, c.env.session.login, c.env.access, positive(c.req.query('before'))), 200);
    })
    .get('/history', async (c) => {
      const db = getDb();
      const slug = c.env.scope?.current;
      const workspace = slug ? await workspaceBySlug(db, slug) : null;
      const history: ChatHistory = workspace
        ? await listHistory(db, workspace.id, c.env.session.login, { before: c.req.query('before') })
        : { conversations: [], more: false };

      return c.json(history, 200);
    })
    .post(
      '/:id/read',
      onlyJson,
      jsonBody(MAX_BODY, 'falta hasta dónde se leyó'),
      body(z.object({ n: z.number().int().min(0).max(999_999_999) })),
      async (c) => {
        const got = await seen(c, c.req.param('id'));
        if (!got) return c.json(MISSING, 404);
        await markRead(got.db, got.conversation, c.env.session.login, c.req.valid('json').n);

        return c.json({ ok: true }, 200);
      },
    );
}

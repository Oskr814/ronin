import { readFile } from 'node:fs/promises';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getDb, type Db } from '@platform/db/db.js';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { workspaceBySlug } from '@platform/integrations/registry/credentials.js';
import { visibleRepos } from '@domains/access/visible.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { stopAnswer } from '@domains/chat/lifecycle.js';
import { getMessage, listHistory, markRead } from '@domains/chat/store.js';
import type { Wake } from '../items/types.js';
import { limited, readForm } from '../form.js';
import { personFrom } from './actions/check.js';
import { cancelChatAction, confirmChatAction, retryChatAction, type Answered } from './actions/confirm.js';
import { askSession } from './commands.js';
import { NOT_A_FAILURE, retryPreview } from './preview-failed.js';
import { MISSING, send, withdraw } from './send.js';
import { chooseFor, sessionChoice } from './session.js';
import type { ChatHistory } from './types.js';
import { readMessageId, readPart } from './thread.js';
import { viewOf, type Viewed } from './view.js';
import { itemViewed, seen, viewed, type Viewer } from './viewed.js';

// The dashboard's chat with ronin (#1079), under /api/chat:
//   GET  /api/chat?item=<id>            the item's conversation; one nobody wrote in yet, empty
//   GET  /api/chat?conversation=<id>    a conversation by its id
//   GET  /api/chat                      a new one in the workspace, empty
//        &before=<n>                    the messages before that one; in a spec's (#1209), its id
//   GET  /api/chat/part?item=<id>&part=<key>  a closed part of a spec's chat, unfolded
//   GET  /api/chat/history?before=<id>  the person's own in the workspace, the last used first
//   POST /api/chat/messages             { clientId, text?, refs?, pageUrl?, files?, item | conversation }
//                                       a message; with neither of the last two, in a new one of the workspace
//   PATCH /api/chat/session            { item | conversation, mode?, model?, effort? } what the person
//                                       chooses for their session; with neither, in a new one of the workspace
//   POST /api/chat/<id>/stop            stops the answer to the person
//   POST /api/chat/<id>/compact         their session goes on with a summary (Compactar)
//   POST /api/chat/<id>/fresh           their session starts a new context (Limpiar); not in a workspace's
//   POST /api/chat/<id>/read            { n } the person read up to there
//   GET  /api/chat/<id>/files/<n>/<i>   a file attached to a message
//   POST /api/chat/actions/<id>/confirm a card of ronin's (#1081): done in the name of who asked for it;
//        { other: true }, with its second button;
//        …/cancel, …/retry             left undone; a new card for one that failed or went stale.
//                                       Only who asked for it; each answers the card as it is now
//   POST /api/chat/<id>/messages/<n>/withdraw  Editar (#1356): their message out, before ronin reads it
//   POST /api/chat/<id>/messages/<n>/retry  Volver a intentar a preview that failed (#1082), once
// An item's is read by who sees its repo; a workspace's, by whose it is and
// nobody else, admins included: to anyone else it isn't there. Writing takes
// the repo's actions.

const NOT_THERE = { error: MISSING } as const;
const MAX_BODY = 1024;

const positive = (value: string | undefined): number | undefined => (value !== undefined && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : undefined);

// The first message shown: its number, or in a spec's chat its conversation's too.
const firstShown = (value: string | undefined): string | undefined => (positive(value) !== undefined || readMessageId(value) ? value : undefined);

const viewer = (c: Context<DashboardEnv>): Viewer => ({ access: c.env.access, login: c.env.session.login });

async function asked(c: Context<DashboardEnv>, db: Db): Promise<Viewed | null> {
  const item = c.req.query('item');
  if (item !== undefined) return itemViewed(viewer(c), db, item);

  const id = c.req.query('conversation');
  if (id !== undefined) {
    const got = await seen(viewer(c), id);

    return got && viewed(c.env.access, got.conversation);
  }

  const entry = (await visibleRepos(c.env.access))[0] ?? null;

  return { conversation: null, kind: 'workspace', entry, branch: null, change: false };
}

// A card's answer: as it is now, and on a 409 why nothing was done.
const card = (c: Context<DashboardEnv>, { status, view, error }: Answered) => c.json({ ...view, ...(error ? { error } : {}) }, status);

const person = (c: Context<DashboardEnv>) => personFrom(c.env.session, c.env.access);

// `wake`: what a card starts runs now, as the page's buttons do.
export function chatRoutes({ wake }: { wake?: Wake } = {}) {
  return new Hono<DashboardEnv>()
    .onError(onError)
    .post('/actions/:id/confirm', onlyJson, jsonBody(MAX_BODY, 'falta la respuesta'), body(z.object({ other: z.boolean().optional() })), async (c) =>
      card(c, await confirmChatAction(person(c), c.req.param('id'), wake, c.req.valid('json').other)),
    )
    .post('/actions/:id/cancel', onlyJson, async (c) => card(c, await cancelChatAction(person(c), c.req.param('id'))))
    .post('/actions/:id/retry', onlyJson, async (c) => card(c, await retryChatAction(person(c), c.req.param('id'), wake)))
    .get('/', async (c) => {
      const db = getDb();
      const what = await asked(c, db);
      if (!what) return c.json(NOT_THERE, 404);

      return c.json(await viewOf(db, what, c.env.session.login, c.env.access, firstShown(c.req.query('before'))), 200);
    })
    .get('/part', async (c) => {
      const db = getDb();
      const what = await itemViewed(viewer(c), db, c.req.query('item') ?? '');
      const read = what?.thread && what.entry && (await readPart(db, what.entry.productRepo, what.thread, c.req.query('part') ?? '', c.env.session.login));

      return read ? c.json(read, 200) : c.json(NOT_THERE, 404);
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
    .post('/messages', limited, async (c) => c.json(await send(viewer(c), c.env.scope?.current ?? null, await readForm(c)), 201))
    .patch('/session', onlyJson, jsonBody(MAX_BODY, 'falta qué se elige'), body(sessionChoice), async (c) =>
      c.json(await chooseFor(viewer(c), c.env.scope?.current ?? null, c.req.valid('json')), 200),
    )
    .post('/:id/stop', onlyJson, async (c) => {
      const got = await seen(viewer(c), c.req.param('id'));
      if (!got) return c.json(NOT_THERE, 404);
      await stopAnswer(got.db, got.conversation, c.env.session.login);

      return c.json({ ok: true }, 200);
    })
    .post('/:id/messages/:n/retry', onlyJson, async (c) => {
      const n = positive(c.req.param('n'));
      if (n === undefined) return c.json({ error: NOT_A_FAILURE }, 404);

      return c.json({ preview: await retryPreview(person(c), c.req.param('id'), n, wake) }, 200);
    })
    .post('/:id/messages/:n/withdraw', onlyJson, async (c) => {
      const n = positive(c.req.param('n'));
      if (n === undefined) return c.json(NOT_THERE, 404);
      await withdraw(viewer(c), c.req.param('id'), n);

      return c.json({ ok: true }, 200);
    })
    .post('/:id/compact', onlyJson, async (c) => {
      await askSession(viewer(c), c.req.param('id'), 'compact');

      return c.json({ ok: true }, 202);
    })
    .post('/:id/fresh', onlyJson, async (c) => {
      await askSession(viewer(c), c.req.param('id'), 'clear');

      return c.json({ ok: true }, 202);
    })
    .post(
      '/:id/read',
      onlyJson,
      jsonBody(MAX_BODY, 'falta hasta dónde se leyó'),
      body(z.object({ n: z.number().int().min(0).max(999_999_999) })),
      async (c) => {
        const got = await seen(viewer(c), c.req.param('id'));
        if (!got) return c.json(NOT_THERE, 404);
        await markRead(got.db, got.conversation, c.env.session.login, c.req.valid('json').n);

        return c.json({ ok: true }, 200);
      },
    )
    .get('/:id/files/:n/:i', async (c) => {
      const got = await seen(viewer(c), c.req.param('id'));
      if (!got) return c.json(NOT_THERE, 404);
      const n = positive(c.req.param('n'));
      const message = n !== undefined ? await getMessage(got.db, got.conversation.id, c.env.session.login, n) : null;
      const file = message?.attachments[Number(c.req.param('i'))];
      if (!file) return c.json({ error: 'no existe ese archivo' }, 404);
      // Deleted once the conversation goes unused for a while (domains/chat/cleanup.ts).
      const bytes = file.path ? await readFile(file.path).catch(() => null) : null;
      if (!bytes) return c.json({ error: 'ese archivo ya no está' }, 404);

      return c.body(bytes, 200, {
        'Content-Type': file.type,
        'Content-Disposition': `inline; filename="${file.name}"`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'",
      });
    });
}

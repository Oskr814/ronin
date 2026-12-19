import { Hono, type Context } from 'hono';
import { readFile } from 'node:fs/promises';
import { getDb, type Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { onError } from '@platform/http/middleware.js';
import { refusal } from '@domains/access/visible.js';
import { sees } from '@domains/access/access.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { issueOfItem } from '@apps/api/dashboard/items/service.js';
import { branchIdOf } from '@domains/model/stack.js';
import { AttachmentRefused, keepAttachments } from '@domains/spec/attachments.js';
import { interruptAnswer, wake } from '@domains/spec/lifecycle.js';
import { getSession, lastSessionOf, listMessages, requestPr, type SpecMessage, type SpecSession } from '@domains/spec/store.js';
import { addMessage } from '@domains/spec/store-messages.js';
import { isAskMark, listAsks } from '@domains/spec/prototype-asks.js';
import { getPrototype, listPrototypes, viewOf } from '@domains/spec/prototypes.js';
import { limited, readForm } from './form.js';
import { askSpec, MAX_SPEC_TEXT as MAX_TEXT } from './spec/ask.js';
import { stopSpecSession } from './spec/stop.js';
import { specOffered } from './spec/offered.js';
import { askMessages } from './spec/thread.js';

// The dashboard's side of a spec's conversation (#772), under /api/spec:
//   POST /api/spec               { item, app?, text?, files? } asks for the
//                                item's issue's spec: the session and its first message
//   GET  /api/spec?item=<id>     the item's last session and its messages
//   GET  /api/spec/<id>          the session and its messages
//   POST /api/spec/<id>/messages { text?, files? } a message, for the next turn
//   GET  /api/spec/<id>/files    the draft, with its patches (Archivos)
//   GET  /api/spec/<id>/attachments/<n>/<i>  a file attached to a message
//   POST /api/spec/<id>/pr       asks for its pull request: the process checks the spec first
//   POST /api/spec/<id>/interrupt  stops the answer under way; the spec goes on (#931)
//   POST /api/spec/<id>/stop     stops it
//   GET  /api/spec/<id>/prototypes/<n>/patch  a prototype's draft change (#801)
//   GET  /api/spec/<id>/prototypes/<n>/html   a prototype's page, its last version (#931)
// Writing takes the repo's actions; reading, seeing the repo. The bodies
// are multipart when they carry files, JSON otherwise.

// What the dashboard shows: never where a file is kept, nor the process.
function shown(session: SpecSession) {
  const { checkout: _c, pid: _p, agentSession: _a, ...rest } = session;

  return { ...rest, files: session.files.map(({ patch: _patch, content: _content, ...f }) => f) };
}

// What the page offered who wrote it is the session's, not the dashboard's.
const shownMessage = ({ offered: _offered, ...m }: SpecMessage) => ({ ...m, attachments: m.attachments.map(({ path: _, ...a }) => a) });

// The issue's page reads the last few at first; the rest, when asked for.
export const LAST_SHOWN = 6;

const NONE = { session: null, messages: [], prototypes: [], asks: [], earlier: 0 };

// With its prototypes (#801) and the changes asked live to them (#931), the
// ones from the first message shown on: the page puts each in the
// conversation by when it was asked for.
async function conversation(db: Db, session: SpecSession, last?: number) {
  const [messages, prototypes, asks] = await Promise.all([listMessages(db, session.id), listPrototypes(db, session.id), listAsks(db, session.id)]);
  const all = messages.filter((m) => !isAskMark(m));
  const earlier = last === undefined ? 0 : Math.max(0, all.length - last);
  const since = earlier ? (all[earlier]?.createdAt ?? '') : '';

  return {
    session: shown(session),
    messages: all.slice(earlier).map(shownMessage),
    prototypes: prototypes.filter((p) => p.createdAt >= since).map(viewOf),
    asks: asks.filter((a) => a.createdAt >= since).flatMap(askMessages),
    earlier,
  };
}

async function seen(c: Context<DashboardEnv>): Promise<{ db: Db; session: SpecSession } | null> {
  const db = getDb();
  const session = await getSession(db, c.req.param('id') ?? '');

  return session && sees(c.env.access, session.repo) ? { db, session } : null;
}

export function specRoutes() {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .post('/', limited, async (c) => {
        const db = getDb();
        const { fields, files } = await readForm(c);
        const session = await askSpec(
          db,
          { login: c.env.session.login, access: c.env.access },
          { item: fields.item ?? '', text: fields.text ?? '', app: fields.app ?? null, files },
        );

        return c.json(await conversation(db, session), 200);
      })
      .get('/', async (c) => {
        const db = getDb();
        const found = await issueOfItem(c.env.access, c.req.query('item') ?? '');
        if (!found) return c.json(NONE, 200);
        const ref = found.ref;
        const issue = ref.kind === 'issue' ? String(ref.number) : branchIdOf(ref.kind === 'work' ? ref.key : '');
        const session = await lastSessionOf(db, found.entry.productRepo, issue);
        const last = c.req.query('all') === '1' ? undefined : LAST_SHOWN;

        return c.json(session ? await conversation(db, session, last) : NONE, 200);
      })
      .get('/:id', async (c) => {
        const got = await seen(c);
        if (!got) return c.json({ error: 'no existe ese spec' }, 404);

        return c.json(await conversation(got.db, got.session), 200);
      })
      .post('/:id/messages', limited, async (c) => {
        const got = await seen(c);
        if (!got) return c.json({ error: 'no existe ese spec' }, 404);
        const { db, session } = got;
        const refused = refusal(c, c.env.access, session.repo, 'acciones');
        if (refused) return refused;
        if (session.status === 'closed') return c.json({ error: 'este spec ya terminó' }, 409);
        const { fields, files } = await readForm(c);
        const text = (fields.text ?? '').trim();
        if (!text && !files.length) return c.json({ error: 'Falta el mensaje.' }, 400);
        if (text.length > MAX_TEXT) return c.json({ error: 'El mensaje es demasiado largo.' }, 400);
        // What ronin may ask for on their behalf in its answer (#1086).
        const offered = await specOffered(db, { login: c.env.session.login, access: c.env.access }, session.item);
        let n: number;
        try {
          n = await addMessage(db, session, {
            author: c.env.session.login,
            text,
            status: 'queued',
            attachments: await keepAttachments(session.id, files),
            offered,
          });
        } catch (error) {
          if (error instanceof AttachmentRefused) return c.json({ error: error.message }, 400);
          throw error;
        }
        await wake(db, session);

        return c.json({ n }, 200);
      })
      .get('/:id/files', async (c) => {
        const got = await seen(c);
        if (!got) return c.json({ error: 'no existe ese spec' }, 404);

        return c.json({ base: got.session.baseSha, specDir: got.session.specDir, files: got.session.files }, 200);
      })
      // A prototype's draft change (#801), as text: the whole change from the base.
      .get('/:id/prototypes/:n/patch', async (c) => {
        const got = await seen(c);
        if (!got) return c.json({ error: 'no existe ese spec' }, 404);
        const prototype = await getPrototype(got.db, got.session.id, Number(c.req.param('n')));
        if (!prototype?.patch) return c.json({ error: 'ese prototipo no tiene un cambio' }, 404);

        return c.body(prototype.patch, 200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Disposition': `inline; filename="prototipo-${prototype.n}.patch"`,
          'X-Content-Type-Options': 'nosniff',
        });
      })
      // A prototype in HTML (#931), its last version: for the conversation's
      // frame, isolated (no scripts, nothing from outside, only framed here).
      .get('/:id/prototypes/:n/html', async (c) => {
        const got = await seen(c);
        if (!got) return c.json({ error: 'no existe ese spec' }, 404);
        const prototype = await getPrototype(got.db, got.session.id, Number(c.req.param('n')));
        if (!prototype?.html) return c.json({ error: 'ese prototipo no tiene una página' }, 404);

        return c.body(prototype.html, 200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'self'",
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        });
      })
      .get('/:id/attachments/:n/:i', async (c) => {
        const got = await seen(c);
        if (!got) return c.json({ error: 'no existe ese spec' }, 404);
        const message = (await listMessages(got.db, got.session.id)).find((m) => m.n === Number(c.req.param('n')));
        const file = message?.attachments[Number(c.req.param('i'))];
        if (!file) return c.json({ error: 'no existe ese archivo' }, 404);
        const bytes = await readFile(file.path).catch(() => null);
        if (!bytes) return c.json({ error: 'ese archivo ya no está' }, 404);

        return c.body(bytes, 200, {
          'Content-Type': file.type,
          'Content-Disposition': `inline; filename="${file.name}"`,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'",
        });
      })
      .post('/:id/pr', async (c) => {
        const got = await seen(c);
        if (!got) return c.json({ error: 'no existe ese spec' }, 404);
        const { db, session } = got;
        const refused = refusal(c, c.env.access, session.repo, 'acciones');
        if (refused) return refused;
        if (session.status === 'closed') return c.json({ error: 'este spec ya terminó' }, 409);
        if (!session.files.length) return c.json({ error: 'ronin todavía no escribió el spec' }, 409);
        if (!(await requestPr(db, session.id, c.env.session.login))) return c.json({ error: 'ya se pidió' }, 409);
        await wake(db, session);
        log.info(`tablero: ${c.env.session.login} pidió abrir el pull request del spec de ${session.issueKey}`);

        return c.json({ ok: true }, 200);
      })
      .post('/:id/interrupt', async (c) => {
        const got = await seen(c);
        if (!got) return c.json({ error: 'no existe ese spec' }, 404);
        const { db, session } = got;
        const refused = refusal(c, c.env.access, session.repo, 'acciones');
        if (refused) return refused;
        const working = (await listMessages(db, session.id)).some((m) => m.author === 'ronin' && m.status === 'working');
        if (session.status === 'closed' || !working) return c.json({ error: 'ronin no está respondiendo' }, 409);
        interruptAnswer(db, session, c.env.session.login);
        log.info(`tablero: ${c.env.session.login} detuvo la respuesta del spec de ${session.issueKey}`);

        return c.json({ ok: true }, 200);
      })
      .post('/:id/stop', async (c) => {
        const got = await seen(c);
        if (!got) return c.json({ error: 'no existe ese spec' }, 404);
        const { db, session } = got;
        const refused = refusal(c, c.env.access, session.repo, 'acciones');
        if (refused) return refused;
        await stopSpecSession(db, { login: c.env.session.login, access: c.env.access }, session);

        return c.json({ ok: true }, 200);
      })
  );
}

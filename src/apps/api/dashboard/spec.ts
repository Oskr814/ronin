import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { readFile } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { notifyChange } from '@platform/events/changes.js';
import { refusal } from '@domains/access/visible.js';
import { sees } from '@domains/access/access.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { issueOfItem } from '@apps/api/dashboard/items/service.js';
import { adoptRepoIssue, adoptTrackerWork } from '@domains/model/tracker-work.js';
import { forgetOpen, trackerIssue } from '@apps/api/dashboard/items/tracker.js';
import { refKey } from '@domains/model/keys.js';
import { branchIdOf, specBranch } from '@domains/model/stack.js';
import { AttachmentRefused, keepAttachments, MAX_BYTES, MAX_FILES, refusalOf } from '@domains/spec/attachments.js';
import type { Upload } from '@domains/spec/types.js';
import { interruptAnswer, start, stop, wake } from '@domains/spec/lifecycle.js';
import { announce } from '@domains/spec/milestones.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { withProductRepo } from '@platform/workers/run.js';
import { createSession, getSession, lastSessionOf, listMessages, requestPr, SpecTaken, type SpecMessage, type SpecSession } from '@domains/spec/store.js';
import { addMessage } from '@domains/spec/store-messages.js';
import { specDirFor } from '@domains/spec/turn.js';
import { getPrototype, listPrototypes, viewOf } from '@domains/spec/prototypes.js';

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

const MAX_TEXT = 20_000;
// The files and the rest of the form.
const MAX_BODY = MAX_FILES * MAX_BYTES + 256 * 1024;

const limited = bodyLimit({
  maxSize: MAX_BODY,
  onError: (c) => c.json({ error: `Se adjuntan hasta ${MAX_FILES} archivos de ${MAX_BYTES / 1024 / 1024} MB.` }, 413),
});

interface Form {
  fields: Record<string, string>;
  files: Upload[];
}

async function readForm(c: Context): Promise<Form> {
  const type = c.req.header('content-type') ?? '';
  if (type.startsWith('application/json')) {
    const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const fields = Object.fromEntries(Object.entries(raw).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : [])));

    return { fields, files: [] };
  }

  const body = await c.req.parseBody({ all: true });
  const fields: Record<string, string> = {};
  const files: Upload[] = [];
  for (const [key, value] of Object.entries(body)) {
    for (const one of Array.isArray(value) ? value : [value]) {
      if (typeof one === 'string') fields[key] = one;
      else if (key === 'files') files.push({ name: one.name, size: one.size, bytes: () => one.arrayBuffer() });
    }
  }

  return { fields, files };
}

// What the dashboard shows: never where a file is kept, nor the process.
function shown(session: SpecSession) {
  const { checkout: _c, pid: _p, agentSession: _a, ...rest } = session;

  return { ...rest, files: session.files.map(({ patch: _patch, content: _content, ...f }) => f) };
}

const shownMessage = (m: SpecMessage) => ({ ...m, attachments: m.attachments.map(({ path: _, ...a }) => a) });

// The issue's page reads the last few at first; the rest, when asked for.
export const LAST_SHOWN = 6;

// With its prototypes (#801), the ones from the first message shown on: the
// page puts each in the conversation by when it was asked for.
async function conversation(db: Db, session: SpecSession, last?: number) {
  const [all, prototypes] = await Promise.all([listMessages(db, session.id), listPrototypes(db, session.id)]);
  const earlier = last === undefined ? 0 : Math.max(0, all.length - last);
  const since = earlier ? (all[earlier]?.createdAt ?? '') : '';

  return {
    session: shown(session),
    messages: all.slice(earlier).map(shownMessage),
    prototypes: prototypes.filter((p) => p.createdAt >= since).map(viewOf),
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
      .post('/', limited, async (c) => {
        const db = getDb();
        const { fields, files } = await readForm(c);
        const item = fields.item ?? '';
        const found = await issueOfItem(c.env.access, item);
        if (!found) return c.json({ error: 'el spec se pide desde un issue' }, 404);
        const repo = found.entry.productRepo;
        const refused = refusal(c, c.env.access, repo, 'acciones');
        if (refused) return refused;
        const text = (fields.text ?? '').trim();
        if (text.length > MAX_TEXT) return c.json({ error: 'El mensaje es demasiado largo.' }, 400);
        const tooMany = refusalOf(files);
        if (tooMany) return c.json({ error: tooMany }, 400);

        const login = c.env.session.login;
        const ref = found.ref;
        // A tracker's issue the model doesn't have yet (#699): it enters it, not delegated, as the old /spec did.
        if (ref.kind === 'work' && ref.pending) {
          const ext = await trackerIssue(found.entry, ref.pending.workspace, ref.tracker.id);
          found.workId = (await adoptTrackerWork(db, repo, ext, login, { origin: 'spec' })).id;
          found.title = ext.title;
        }
        const issueNumber = ref.kind === 'issue' ? ref.number : null;
        const issue = issueNumber !== null ? String(issueNumber) : branchIdOf(ref.kind === 'work' ? ref.key : '');
        // A GitHub issue of a repo whose issues are GitHub's goes into the model, as the old /spec did.
        let workId = found.workId;
        if (issueNumber !== null && !workId) {
          const adopted = await adoptRepoIssue(db, repo, issueNumber, { origin: 'spec', by: login }).catch((error) => {
            log.error(`spec ${repo}#${issueNumber}: no se pudo tener el issue en el modelo`, error);
            return false;
          });
          if (adopted) workId = await workIdOf(db, repo, issueNumber);
        }
        let session: SpecSession;
        try {
          session = await createSession(db, {
            repo,
            issue,
            issueNumber,
            issueKey: ref.kind === 'work' ? ref.key : `${repo}#${issueNumber}`,
            workId: workId ?? null,
            item,
            appName: (fields.app ?? '').trim() || null,
            requestedBy: login,
            branch: specBranch(issue),
            specDir: specDirFor(config.specDir, found.title),
          });
        } catch (error) {
          if (error instanceof SpecTaken) return c.json({ error: error.message }, 409);
          throw error;
        }
        // The first message: what the person said to start with, or nothing (ronin analyzes the issue).
        try {
          await addMessage(db, session, { author: login, text, status: 'queued', attachments: await keepAttachments(session.id, files) });
        } catch (error) {
          if (error instanceof AttachmentRefused) return c.json({ error: error.message }, 400);
          throw error;
        }
        start(session);
        void withActiveRepo(found.entry, () => announce(db, session, { kind: 'started', by: login }));
        // The sidebar shows it at once; a tracker's issue it took leaves that list.
        notifyChange({ type: 'github', repo });
        forgetOpen();
        log.info(`tablero: ${login} pidió el spec de ${session.issueKey}`);

        return c.json(await conversation(db, (await getSession(db, session.id))!), 200);
      })
      .get('/', async (c) => {
        const db = getDb();
        const found = await issueOfItem(c.env.access, c.req.query('item') ?? '');
        if (!found) return c.json({ session: null, messages: [], prototypes: [], earlier: 0 }, 200);
        const ref = found.ref;
        const issue = ref.kind === 'issue' ? String(ref.number) : branchIdOf(ref.kind === 'work' ? ref.key : '');
        const session = await lastSessionOf(db, found.entry.productRepo, issue);
        const last = c.req.query('all') === '1' ? undefined : LAST_SHOWN;

        return c.json(session ? await conversation(db, session, last) : { session: null, messages: [], prototypes: [], earlier: 0 }, 200);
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
        let n: number;
        try {
          n = await addMessage(db, session, { author: c.env.session.login, text, status: 'queued', attachments: await keepAttachments(session.id, files) });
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
        if (session.status === 'closed') return c.json({ ok: true }, 200);
        await stop(db, session, c.env.session.login);
        void withProductRepo(session.repo, () => announce(db, session, { kind: 'stopped', by: c.env.session.login })).catch(() => {});
        log.info(`tablero: ${c.env.session.login} detuvo el spec de ${session.issueKey}`);

        return c.json({ ok: true }, 200);
      })
  );
}

async function workIdOf(db: Db, repo: string, number: number): Promise<string | null> {
  const row = await db
    .selectFrom('external_refs')
    .select('entity_id')
    .where('entity_type', '=', 'work')
    .where('kind', '=', 'work')
    .where('external_id', '=', refKey(repo, number))
    .executeTakeFirst();

  return row?.entity_id ?? null;
}

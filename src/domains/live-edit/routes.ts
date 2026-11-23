import { Hono } from 'hono';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { anyObject, jsonBody, onlyJson } from '@platform/http/middleware.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { readPreviewOf } from '../previews/index.js';
import { prOfItem } from '../items/service.js';
import { refusal } from '../access/visible.js';
import { sees } from '../access/access.js';
import { sameLogin } from '@platform/github/login.js';
import type { DashboardEnv } from '../access/http.js';
import { createSession, getSession, issueToken, listRequests, openSessionOf, SessionTaken, updateSession, type LiveSession } from './store.js';
import { applyKept, discardKept, KeptRefused } from './kept.js';
import { LIVE_WORKER } from './worker.js';

// The dashboard's side of a live session (#752), under /api/live:
//   POST /api/live { item }   opens one on the item's PR's preview, or
//                             answers the one its owner already has open
//   GET  /api/live/<id>         the session and its requests
//   GET  /api/live/<id>/files   its pending changes, with their patches (Archivos)
//   GET  /api/live/<id>/enter   waits for it to be open and goes to the
//                               preview with a link of one use: as its
//                               owner, or, for anyone else, to watch.
//   POST /api/live/<id>/finish  { message, amend } its owner finishes it
//   POST /api/live/<id>/discard its owner discards it
//   POST /api/live/<id>/close   an administrator closes it, keeping what's pending
//   POST /api/live/<id>/kept/<apply|discard> { message } what a closed
//                               session kept on its branch apart, applied to
//                               the PR or thrown away (taking it up again is
//                               POST /api/live with `resumeFrom`)
// Finishing and discarding go to the session's own process (proxy.ts's
// /__ronin/control), in the loopback the API and the runner share.

const MAX_BODY = 4 * 1024;
const ENTER_WAIT_MS = 30_000;

// What the dashboard shows of it: what's pending, without the patches, and
// never how to reach its process.
function shown(session: LiveSession) {
  const { control: _, ...rest } = session;
  return { ...rest, files: session.files.map(({ patch: _p, ...file }) => file) };
}

// Asks the session's process to finish or discard it.
async function toSession(
  session: LiveSession,
  action: 'finish' | 'discard' | 'close',
  body: Record<string, unknown> = {},
): Promise<{ ok: boolean; error?: string }> {
  if (!session.control) return { ok: false, error: 'la sesión no está abierta' };
  try {
    const res = await fetch(`http://127.0.0.1:${session.control.port}/__ronin/control/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Ronin-Control': session.control.token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    if (res.ok) return { ok: true };
    const out = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, error: out.error ?? 'la sesión no respondió' };
  } catch {
    return { ok: false, error: 'no se pudo hablar con el proceso de la sesión' };
  }
}

export function liveRoutes() {
  return new Hono<DashboardEnv>()
    .post('/', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
      const item = String(c.req.valid('json').item ?? '');
      const resumeFrom = typeof c.req.valid('json').resumeFrom === 'string' ? String(c.req.valid('json').resumeFrom) : undefined;
      const found = await prOfItem(c.env.access, item);
      if (!found) return c.json({ error: 'ese ítem no tiene un pull request' }, 404);
      const repo = found.entry.productRepo;
      const refused = refusal(c, c.env.access, repo, 'acciones');
      if (refused) return refused;
      const db = getDb();
      if (!db) return c.json({ error: 'editar en vivo necesita la base de datos de ronin' }, 409);

      const login = c.env.session.login;
      const open = await openSessionOf(db, repo, found.prNumber);
      if (open) {
        if (sameLogin(open.owner, login)) return c.json({ session: shown(open) }, 200);
        return c.json({ error: `ya hay una sesión en vivo en esta preview, de ${open.owner}` }, 409);
      }
      const preview = await withActiveRepo(found.entry, () => readPreviewOf(found.prNumber));
      if (!preview || preview.preparing || preview.updating) return c.json({ error: 'la preview tiene que estar arriba y lista para editarla en vivo' }, 409);

      // Taking up what an earlier session kept: its own owner, on the same preview.
      if (resumeFrom) {
        const from = await getSession(db, resumeFrom);
        if (!from || from.repo !== repo || from.prNumber !== found.prNumber || from.leftover?.state !== 'kept')
          return c.json({ error: 'esos cambios ya no están guardados' }, 409);
        if (!sameLogin(from.owner, login)) return c.json({ error: `solo ${from.owner} retoma sus cambios` }, 403);
      }

      let session: LiveSession;
      try {
        session = await createSession(db, { repo, prNumber: found.prNumber, owner: login });
      } catch (error) {
        if (error instanceof SessionTaken) return c.json({ error: error.message }, 409);
        throw error;
      }
      launchWorker(LIVE_WORKER, { repo, prNumber: found.prNumber, session: session.id, ...(resumeFrom ? { resumeFrom } : {}) });
      log.info(`tablero: ${login} abrió una sesión en vivo en ${repo}#${found.prNumber}`);

      return c.json({ session: shown(session) }, 200);
    })
    .get('/:id', async (c) => {
      const db = getDb();
      const session = db ? await getSession(db, c.req.param('id')) : null;
      if (!db || !session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);

      return c.json({ session: shown(session), requests: await listRequests(db, session.id) }, 200);
    })
    .get('/:id/files', async (c) => {
      const db = getDb();
      const session = db ? await getSession(db, c.req.param('id')) : null;
      if (!session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);

      return c.json({ base: session.baseSha, files: session.files }, 200);
    })
    .post('/:id/close', async (c) => {
      const db = getDb();
      const session = db ? await getSession(db, c.req.param('id')) : null;
      if (!session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);
      if (!c.env.access.admin) return c.json({ error: 'solo un administrador cierra la sesión de otra persona' }, 403);
      const done = await toSession(session, 'close', { by: c.env.session.login });
      if (!done.ok) return c.json({ error: done.error ?? 'no se pudo' }, 409);
      log.info(`tablero: ${c.env.session.login} cerró la sesión en vivo de ${session.owner} en ${session.repo}#${session.prNumber}`);

      return c.json({ ok: true }, 200);
    })
    .post('/:id/kept/:action{apply|discard}', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
      const db = getDb();
      const session = db ? await getSession(db, c.req.param('id')) : null;
      if (!db || !session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);
      if (session.leftover?.state !== 'kept') return c.json({ error: 'esos cambios ya no están guardados' }, 409);
      const action = c.req.param('action') as 'apply' | 'discard';
      const login = c.env.session.login;
      const mine = sameLogin(session.owner, login);
      if (!mine && !(action === 'discard' && c.env.access.admin)) return c.json({ error: `solo ${session.owner} decide qué hacer con sus cambios` }, 403);
      try {
        if (action === 'apply') await applyKept(session, String(c.req.valid('json').message ?? ''));
        else await discardKept(session);
      } catch (error) {
        if (error instanceof KeptRefused) return c.json({ error: error.message }, 409);
        throw error;
      }
      await updateSession(db, session.id, { leftoverState: action === 'apply' ? 'applied' : 'discarded' });
      log.info(
        `tablero: ${login} ${action === 'apply' ? 'aplicó' : 'descartó'} lo que guardó la sesión en vivo de ${session.owner} en ${session.repo}#${session.prNumber}`,
      );

      return c.json({ ok: true }, 200);
    })
    .post('/:id/:action{finish|discard}', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
      const db = getDb();
      const session = db ? await getSession(db, c.req.param('id')) : null;
      if (!session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);
      if (!sameLogin(session.owner, c.env.session.login)) return c.json({ error: `solo ${session.owner} finaliza o descarta esta sesión` }, 403);
      const action = c.req.param('action') as 'finish' | 'discard';
      const body = c.req.valid('json');
      const done = await toSession(session, action, action === 'finish' ? { message: String(body.message ?? ''), amend: body.amend === true } : {});
      if (!done.ok) return c.json({ error: done.error ?? 'no se pudo' }, 409);
      log.info(`tablero: ${c.env.session.login} ${action === 'finish' ? 'finalizó' : 'descartó'} la sesión en vivo de ${session.repo}#${session.prNumber}`);

      return c.json({ ok: true }, 200);
    })
    .get('/:id/enter', async (c) => {
      const db = getDb();
      const id = c.req.param('id');
      let session = db ? await getSession(db, id) : null;
      if (!db || !session || !sees(c.env.access, session.repo)) return c.html(page('No existe esa sesión en vivo.'), 404);

      const deadline = Date.now() + ENTER_WAIT_MS;
      while (session && session.status === 'starting' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        session = await getSession(db, id);
      }
      if (!session || session.status === 'closed')
        return c.html(page(session?.error ? `La sesión no se pudo abrir: ${session.error}.` : 'Esta sesión en vivo ya terminó.'), 409);
      if (session.status === 'starting' || !session.previewUrl)
        return c.html(page('La sesión todavía se está abriendo. Vuelve a intentarlo en unos segundos.'), 503);

      const login = c.env.session.login;
      const token = await issueToken(db, id, login, sameLogin(session.owner, login) ? 'owner' : 'viewer');

      return c.redirect(`${new URL(session.previewUrl).origin}/__ronin/enter?t=${encodeURIComponent(token)}`, 302);
    });
}

function page(text: string): string {
  const safe = text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

  return `<!doctype html><meta charset="utf-8"><title>ronin</title><body style="font:15px system-ui;padding:32px">${safe}</body>`;
}

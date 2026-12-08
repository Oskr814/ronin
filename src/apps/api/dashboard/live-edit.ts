import { Hono } from 'hono';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';
import { anyObject, jsonBody, onlyJson } from '@platform/http/middleware.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { readPreviewOf } from '@domains/previews/preview.js';
import { prOfItem } from '@apps/api/dashboard/items/service.js';
import { refusal } from '@domains/access/visible.js';
import { sees } from '@domains/access/access.js';
import { sameLogin } from '@platform/github/login.js';
import type { DashboardEnv } from '@domains/access/types.js';
import {
  createSession,
  getSession,
  issueToken,
  LIVE_WORKER,
  listRequests,
  openSessionOf,
  SessionTaken,
  updateSession,
} from '@domains/previews/live-edit/store.js';
import type { LiveSession } from '@domains/previews/live-edit/types.js';
import { applyKept, discardKept, KeptRefused } from '@domains/previews/live-edit/kept.js';
import { toSession } from '@domains/previews/live-edit/control.js';

// The dashboard's side of the chat over a preview (#752; on the PR's
// companion since #898, part 6b), under /api/live:
//   POST /api/live { item }   opens one on the item's PR's preview, or
//                             answers the one its owner already has open
//   GET  /api/live/<id>         the chat
//   GET  /api/live/<id>/files   what an old live session left pending (Archivos)
//   GET  /api/live/<id>/enter   waits for it to be open and goes to the
//                               preview with a link of one use: as its
//                               owner, or, for anyone else, to watch.
//   POST /api/live/<id>/close   its owner or an administrator closes it;
//                               its changes, the PR's, stay as they are
//   POST /api/live/<id>/kept/<apply|discard> { message } what an old live
//                               session kept on its branch apart, applied to
//                               the PR or thrown away
// Closing goes to the chat's own process (proxy.ts's /__ronin/control), in
// the loopback the API and the runner share. Sending or discarding the
// changes is the companion's (items/routes/companion.ts).

const MAX_BODY = 4 * 1024;
const ENTER_WAIT_MS = 30_000;

// What the dashboard shows of it: what's pending, without the patches, and
// never how to reach its process.
function shown(session: LiveSession) {
  const { control: _, ...rest } = session;
  return { ...rest, files: session.files.map(({ patch: _p, ...file }) => file) };
}

export function liveRoutes() {
  return new Hono<DashboardEnv>()
    .post('/', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
      const item = String(c.req.valid('json').item ?? '');
      const found = await prOfItem(c.env.access, item);
      if (!found) return c.json({ error: 'ese ítem no tiene un pull request' }, 404);
      const repo = found.entry.productRepo;
      const refused = refusal(c, c.env.access, repo, 'acciones');
      if (refused) return refused;
      const db = getDb();

      const login = c.env.session.login;
      const open = await openSessionOf(db, repo, found.prNumber);
      if (open) {
        if (sameLogin(open.owner, login)) return c.json({ session: shown(open) }, 200);
        return c.json({ error: `ya hay un chat abierto en esta preview, de ${open.owner}` }, 409);
      }
      const preview = await withActiveRepo(found.entry, () => readPreviewOf(found.prNumber));
      if (!preview || preview.preparing || preview.updating)
        return c.json({ error: 'la preview tiene que estar arriba y lista para pedir cambios en ella' }, 409);

      let session: LiveSession;
      try {
        session = await createSession(db, { repo, prNumber: found.prNumber, owner: login });
      } catch (error) {
        if (error instanceof SessionTaken) return c.json({ error: error.message }, 409);
        throw error;
      }
      launchWorker(LIVE_WORKER, { repo, prNumber: found.prNumber, session: session.id });
      log.info(`tablero: ${login} abrió el chat de la preview de ${repo}#${found.prNumber}`);

      return c.json({ session: shown(session) }, 200);
    })
    .get('/:id', async (c) => {
      const db = getDb();
      const session = await getSession(db, c.req.param('id'));
      if (!session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);

      return c.json({ session: shown(session), requests: await listRequests(db, session.id) }, 200);
    })
    .get('/:id/files', async (c) => {
      const db = getDb();
      const session = await getSession(db, c.req.param('id'));
      if (!session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);

      return c.json({ base: session.baseSha, files: session.files }, 200);
    })
    .post('/:id/close', async (c) => {
      const db = getDb();
      const session = await getSession(db, c.req.param('id'));
      if (!session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);
      if (!sameLogin(session.owner, c.env.session.login) && !c.env.access.admin)
        return c.json({ error: 'solo un administrador cierra el chat de otra persona' }, 403);
      const done = await toSession(session, 'close', { by: c.env.session.login });
      if (!done.ok) return c.json({ error: done.error ?? 'no se pudo' }, 409);
      log.info(`tablero: ${c.env.session.login} cerró el chat de ${session.owner} en ${session.repo}#${session.prNumber}`);

      return c.json({ ok: true }, 200);
    })
    .post('/:id/kept/:action{apply|discard}', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
      const db = getDb();
      const session = await getSession(db, c.req.param('id'));
      if (!session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);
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
    .get('/:id/enter', async (c) => {
      const db = getDb();
      const id = c.req.param('id');
      let session = await getSession(db, id);
      if (!session || !sees(c.env.access, session.repo)) return c.html(page('No existe esa sesión en vivo.'), 404);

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

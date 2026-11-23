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
import { createSession, getSession, issueToken, openSessionOf, SessionTaken, type LiveSession } from './store.js';
import { LIVE_WORKER } from './worker.js';

// The dashboard's side of a live session (#752), under /api/live:
//   POST /api/live { item }   opens one on the item's PR's preview, or
//                             answers the one its owner already has open
//   GET  /api/live/<id>       the session
//   GET  /api/live/<id>/enter waits for it to be open and goes to the
//                             preview with a link of one use: as its owner,
//                             or, for anyone else, to watch.

const MAX_BODY = 4 * 1024;
const ENTER_WAIT_MS = 30_000;

// What the dashboard shows of it: what's pending, without the patches.
function shown(session: LiveSession) {
  return { ...session, files: session.files.map(({ patch: _, ...file }) => file) };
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
      if (!db) return c.json({ error: 'editar en vivo necesita la base de datos de ronin' }, 409);

      const login = c.env.session.login;
      const open = await openSessionOf(db, repo, found.prNumber);
      if (open) {
        if (sameLogin(open.owner, login)) return c.json({ session: shown(open) }, 200);
        return c.json({ error: `ya hay una sesión en vivo en esta preview, de ${open.owner}` }, 409);
      }
      const preview = await withActiveRepo(found.entry, () => readPreviewOf(found.prNumber));
      if (!preview || preview.preparing || preview.updating) return c.json({ error: 'la preview tiene que estar arriba y lista para editarla en vivo' }, 409);

      let session: LiveSession;
      try {
        session = await createSession(db, { repo, prNumber: found.prNumber, owner: login });
      } catch (error) {
        if (error instanceof SessionTaken) return c.json({ error: error.message }, 409);
        throw error;
      }
      launchWorker(LIVE_WORKER, { repo, prNumber: found.prNumber, session: session.id });
      log.info(`tablero: ${login} abrió una sesión en vivo en ${repo}#${found.prNumber}`);

      return c.json({ session: shown(session) }, 200);
    })
    .get('/:id', async (c) => {
      const db = getDb();
      const session = db ? await getSession(db, c.req.param('id')) : null;
      if (!session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);

      return c.json({ session: shown(session) }, 200);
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

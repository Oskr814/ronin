import { Hono } from 'hono';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { anyObject, jsonBody, onlyJson } from '@platform/http/middleware.js';
import { sees } from '@domains/access/access.js';
import { can } from '@domains/access/team.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { getSession, issueToken, listRequests, updateSession } from '@domains/previews/live-edit/store.js';
import type { LiveSession } from '@domains/previews/live-edit/types.js';
import { applyKept, discardKept, KeptRefused } from '@domains/previews/live-edit/kept.js';

// The dashboard's side of the chat over a preview (#752; on the PR's
// companion since #898, part 6b, and with every preview up since part 6c),
// under /api/live:
//   GET  /api/live/<id>         the chat
//   GET  /api/live/<id>/files   what an old live session left pending (Archivos)
//   GET  /api/live/<id>/enter   waits for it to be open and goes to the
//                               preview with a link of one use: to ask for
//                               changes, for who can write to the
//                               repository; to watch, for anyone else.
//   POST /api/live/<id>/kept/<apply|discard> { message } what an old live
//                               session kept on its branch apart, applied to
//                               the PR or thrown away
// The chat starts and ends with the preview (live-edit/launch.ts). Sending
// or discarding the changes is the companion's (items/routes/companion.ts).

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
    .post('/:id/kept/:action{apply|discard}', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
      const db = getDb();
      const session = await getSession(db, c.req.param('id'));
      if (!session || !sees(c.env.access, session.repo)) return c.json({ error: 'no existe esa sesión' }, 404);
      if (session.leftover?.state !== 'kept') return c.json({ error: 'esos cambios ya no están guardados' }, 409);
      const action = c.req.param('action') as 'apply' | 'discard';
      const login = c.env.session.login;
      // Both are logins of ronin's, not of GitHub.
      const mine = session.owner.toLowerCase() === login.toLowerCase();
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
      if (!session || !sees(c.env.access, session.repo)) return c.html(page('No existe ese chat.'), 404);

      const deadline = Date.now() + ENTER_WAIT_MS;
      while (session && session.status === 'starting' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        session = await getSession(db, id);
      }
      if (!session || session.status === 'closed')
        return c.html(
          page(session?.error ? `El chat no se pudo abrir: ${session.error}.` : 'Este chat ya terminó: vuelve a abrir la preview desde el tablero.'),
          409,
        );
      if (session.status === 'starting' || !session.previewUrl)
        return c.html(page('El chat todavía se está abriendo. Vuelve a intentarlo en unos segundos.'), 503);

      const login = c.env.session.login;
      // Who can write to the repository asks for changes; the rest watch.
      const token = await issueToken(db, id, login, can(c.env.access, session.repo, 'acciones') ? 'owner' : 'viewer');

      return c.redirect(`${new URL(session.previewUrl).origin}/__ronin/enter?t=${encodeURIComponent(token)}`, 302);
    });
}

function page(text: string): string {
  const safe = text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

  return `<!doctype html><meta charset="utf-8"><title>ronin</title><body style="font:15px system-ui;padding:32px">${safe}</body>`;
}

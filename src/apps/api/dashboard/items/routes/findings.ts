import { Hono } from 'hono';
import { log } from '@platform/logger.js';
import { getDb } from '@platform/db/db.js';
import { onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { refusal } from '@domains/access/visible.js';
import { answersOf } from '@domains/review/findings/answers.js';
import { getFinding, listFindings, reanchor, reopenFinding, resolveFinding } from '@domains/review/findings/store.js';
import { filesContext } from '../service.js';
import { NO_PR } from './shared.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_FINDING = { error: 'ese hallazgo no es de este pull request' };

// A PR's findings anchored to its code (#1149): read placed on the head's
// diff, and resolved or opened again by a person.
export function findingsRoutes() {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      // The PR's, placed on its head: a new head moves each one to where its line went (or leaves it stale).
      .get('/:id/files/findings', async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);

        const db = getDb();
        const repo = ctx.entry.productRepo;
        const headSha = ctx.files.headSha || null;
        if (headSha && !ctx.files.error) await reanchor(db, { repo, pr: ctx.prNumber, headSha, files: ctx.files.files });

        // The answers of the chat that marked it (part 5), the last one first: the page shows the marks of one.
        const [findings, answers] = await Promise.all([listFindings(db, repo, ctx.prNumber), answersOf(db, repo, ctx.prNumber)]);

        return c.json({ headSha, findings, answers }, 200);
      })
      // As JSON, like every write: a form from another site can't send it.
      .post('/:id/files/findings/:fid/:what{resolve|reopen}', onlyJson, async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);

        const repo = ctx.entry.productRepo;
        const refused = refusal(c, c.env.access, repo, 'acciones');
        if (refused) return refused;

        const id = c.req.param('fid');
        if (!UUID.test(id)) return c.json(NO_FINDING, 404);

        const db = getDb();
        const key = { repo, pr: ctx.prNumber, id };
        if (!(await getFinding(db, key))) return c.json(NO_FINDING, 404);

        const resolving = c.req.param('what') === 'resolve';
        const finding = resolving ? await resolveFinding(db, { ...key, by: c.env.session.login }) : await reopenFinding(db, key);
        if (!finding) return c.json({ error: resolving ? 'ese hallazgo no se puede resolver' : 'ese hallazgo no está resuelto' }, 409);

        log.info(`tablero: ${c.env.session.login} ${resolving ? 'resolvió' : 'volvió a abrir'} un hallazgo de ${repo}#${ctx.prNumber}`);

        return c.json({ finding }, 200);
      })
  );
}

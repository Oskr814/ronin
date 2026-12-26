import { Hono } from 'hono';
import { config } from '@platform/config/config.js';
import { loadRepos } from '@platform/config/repos.js';
import { adminsOnly, anyObject, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import type { DashboardEnv, Access } from '@domains/access/types.js';
import { sees } from '@domains/access/access.js';
import { HISTORY_DAYS } from '@platform/agents/runs.js';
import { decisionScope, requestDetail, requestImage, requestPage, requestPatch, requestRow, withTeamPr } from '@domains/portal/board.js';
import { repoGithub } from '@apps/api/dashboard/items/github.js';
import { plainPage } from '../live-page.js';
import type { Wake } from './items/types.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { createAccount, editAccount, portalAdminView, sendAccountLink } from '@domains/portal/admin.js';
import type { PortalAdminContext } from '@domains/portal/types.js';
import { refusal, visibleRepos, visibleRuns } from '@domains/access/visible.js';
import { missingPortalConfig } from '@domains/portal/http.js';
import { listUsers } from '@domains/access/accounts.js';
import { requestWorkChanges, requestWorkItem } from '@domains/portal/tracker.js';
import { getDb } from '@platform/db/db.js';
import { devDecide, parseDevDecision } from '@domains/portal/dev-decision.js';
import { decideRequest } from './requests/decide.js';
import { personFrom } from './chat/actions/check.js';
import { seenByTeam, writeToPerson } from '@domains/portal/team-conversation.js';
import { parseCloseReason, teamClose } from '@domains/portal/team-close.js';
import { removePriority } from '@domains/portal/priority.js';
import { byPriority, getRequest, listRequests, TEXT_MAX } from '@domains/portal/requests.js';
import type { PortalRequest } from '@domains/portal/types.js';
import { MAX_IMAGE_BYTES, MAX_IMAGES, parseImages } from '@domains/portal/images.js';

// Four images as data URLs, and the text.
const MAX_MESSAGE_BODY = MAX_IMAGES * Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64 * 1024;

// The portal from the dashboard, in Hono (#235, stage 6) — server/
// apps/api/routes.ts mounts them:
//   /api/requests…        the requests of the repos the session sees (#132)
//   /api/portal-admin…   the portal's accounts, for the dashboard's admins (#114)

// GET /api/requests                         the requests, newest first
// GET /api/requests/<n>                     one, with its activity and runs
// GET /api/requests/<n>/img/<file>          an image of its conversation
// GET /api/requests/<n>/prototype/<round>     a prototype's diff
// GET /api/requests/<n>/prototypes/<round>/page  a fast prototype's page, only to look at (#1467)
// GET /api/requests/<n>/reproduction/<round>  a reproduction's diff
// POST /api/requests/<n>/decision           { decision: deploy|review|decline|redirect, reason?, approach? }: a dev decides it (#353, #739), or a big one in its issue: review, done without a spec (#1467)
// POST /api/requests/<n>/messages           { text, images? }: the team writes to the person (#353)
// POST /api/requests/<n>/close              { reason }: the team closes it, without an issue (#404)
// POST /api/requests/<n>/priority/remove    { reason }: the team takes its prioritario away (#430)
// A request of a repo the session sees, or none: one it doesn't see is one
// that isn't there.
async function visibleRequest(access: Access, n: string) {
  const request = /^\d+$/.test(n) ? await getRequest(Number(n)) : undefined;
  return request && sees(access, request.repo) ? request : undefined;
}

// The open PRs each repo's issues have (items/github.ts, cached), for a big
// request's PR (withTeamPr).
async function prLinks(entries: RepoEntry[]): Promise<(repo: string) => Record<number, number> | undefined> {
  const github = await Promise.all(entries.map((entry) => repoGithub(entry)));
  return (repo) => github.find((gh) => gh?.repo === repo)?.prIssue;
}

// With another tracker (#501), the PR ronin opened for a request's work,
// as the model has it, when the request doesn't keep one (a big one's):
// read on every visit, as withTeamPr.
async function withWorkPrs(requests: PortalRequest[]): Promise<PortalRequest[]> {
  const db = getDb();
  const asked = requests.filter((r) => r.work && !r.pr).map((r) => ({ work: r.work!, repo: r.repo }));
  if (!asked.length) return requests;

  const prs = await requestWorkChanges(db, asked);

  return requests.map((r) => (r.work && !r.pr && prs.has(r.work.id) ? { ...r, pr: prs.get(r.work.id)! } : r));
}

// A request as the dashboard shows it, with its big one's PR.
async function detailOf(access: Access, given: PortalRequest) {
  const [request] = await withWorkPrs([given]);
  const users = new Map((await listUsers()).map((u) => [u.id, u]));
  const entries = await visibleRepos(access);
  const prIssue = await prLinks(entries.filter((e) => e.productRepo === request.repo));
  const detail = requestDetail(
    withTeamPr(request, prIssue(request.repo)),
    users.get(request.userId),
    entries,
    await visibleRuns(access, HISTORY_DAYS),
    await decisionScope(request),
  );
  // Its issue in another tracker, as the tablero opens it (#501).
  const db = getDb();
  const workItem = request.work ? await requestWorkItem(db, request.work) : null;

  return { ...detail, workItem };
}

export function requestsRoutes({ wake }: { wake?: Wake } = {}) {
  const missing = { error: 'no existe ese pedido' };
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .get('/', async (c) => {
        const access = c.env.access;
        const requests = await withWorkPrs((await listRequests()).filter((r) => sees(access, r.repo)));
        const users = new Map(requests.length ? (await listUsers()).map((u) => [u.id, u]) : []);
        const [entries, runs] = await Promise.all([visibleRepos(access), visibleRuns(access, HISTORY_DAYS)]);
        const prIssue = await prLinks(entries);
        // Newest first, the prioritarios still open above (#430).
        return c.json(
          {
            requests: requests
              .map((r) => requestRow(withTeamPr(r, prIssue(r.repo)), users.get(r.userId), entries, runs))
              .sort((a, b) => b.number - a.number)
              .sort(byPriority),
          },
          200,
        );
      })
      .get('/:n', async (c) => {
        const request = await visibleRequest(c.env.access, c.req.param('n'));
        if (!request) return c.json(missing, 404);
        // Someone of the team opened it: the person's answer is seen.
        if (request.personReplied) await seenByTeam(request.number);
        return c.json(await detailOf(c.env.access, request), 200);
      })
      .get('/:n/img/:file', async (c) => {
        const request = await visibleRequest(c.env.access, c.req.param('n'));
        if (!request) return c.json(missing, 404);
        const image = await requestImage(request, c.req.param('file'));
        if (!image) return c.json({ error: 'no existe esa imagen' }, 404);
        return c.body(new Uint8Array(image.data), 200, { 'Content-Type': image.type, 'Cache-Control': 'private, max-age=86400' });
      })
      .get('/:n/:of{prototype|reproduction}/:round', async (c) => {
        const request = await visibleRequest(c.env.access, c.req.param('n'));
        if (!request) return c.json(missing, 404);
        const prototype = c.req.param('of') === 'prototype';
        const patch = await requestPatch(request, Number(c.req.param('round')), prototype ? 'prototype' : 'reproduction');
        if (patch === null) return c.json({ error: prototype ? 'ese prototipo no dejó diff' : 'esa reproducción no dejó diff' }, 404);
        return c.json({ patch }, 200);
      })
      .get('/:n/prototypes/:round/page', async (c) => {
        const request = await visibleRequest(c.env.access, c.req.param('n'));
        const page = request && (await requestPage(request, Number(c.req.param('round'))));

        return page ? plainPage(c, page.html) : c.json({ error: 'no existe ese prototipo' }, 404);
      })
      .post('/:n/messages', onlyJson, jsonBody(MAX_MESSAGE_BODY, 'El mensaje no llegó bien (¿imágenes muy pesadas?).'), anyObject(), async (c) => {
        const request = await visibleRequest(c.env.access, c.req.param('n'));
        if (!request) return c.json(missing, 404);
        const refused = refusal(c, c.env.access, request.repo, 'acciones');
        if (refused) return refused;
        const body = c.req.valid('json');
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (text.length > TEXT_MAX) return c.json({ error: `El mensaje puede tener hasta ${TEXT_MAX} caracteres.` }, 400);
        const written = await writeToPerson(request.number, { text, images: parseImages(body.images), by: c.env.session.login });
        return c.json(await detailOf(c.env.access, written), 200);
      })
      // As writing to the person: the repo's actions.
      .post('/:n/close', onlyJson, jsonBody(16 * 1024, 'falta el motivo'), anyObject(), async (c) => {
        const request = await visibleRequest(c.env.access, c.req.param('n'));
        if (!request) return c.json(missing, 404);
        const refused = refusal(c, c.env.access, request.repo, 'acciones');
        if (refused) return refused;
        const closed = await teamClose(request.number, { reason: parseCloseReason(c.req.valid('json')), by: c.env.session.login });
        return c.json(await detailOf(c.env.access, closed), 200);
      })
      // As closing it: the repo's actions.
      .post('/:n/priority/remove', onlyJson, jsonBody(16 * 1024, 'falta el motivo'), anyObject(), async (c) => {
        const request = await visibleRequest(c.env.access, c.req.param('n'));
        if (!request) return c.json(missing, 404);
        const refused = refusal(c, c.env.access, request.repo, 'acciones');
        if (refused) return refused;
        const body = c.req.valid('json');
        const removed = await removePriority(request.number, { reason: typeof body.reason === 'string' ? body.reason : '', by: c.env.session.login });
        return c.json(await detailOf(c.env.access, removed), 200);
      })
      // Making it or not is the repo's actions; deploying it without anyone
      // else's review, its deploys too.
      .post('/:n/decision', onlyJson, jsonBody(16 * 1024, 'falta la decisión'), anyObject(), async (c) => {
        const request = await visibleRequest(c.env.access, c.req.param('n'));
        if (!request) return c.json(missing, 404);
        const input = parseDevDecision(c.req.valid('json'));
        for (const perm of input.decision === 'deploy' ? (['acciones', 'desplegar'] as const) : (['acciones'] as const)) {
          const refused = refusal(c, c.env.access, request.repo, perm);
          if (refused) return refused;
        }
        const { session } = c.env;
        // A big one done without a spec (#1467): its issue, delegated.
        if (input.decision === 'review' && request.status === 'big') {
          const { request: taken } = await decideRequest(personFrom(session, c.env.access), request.number, { how: 'direct', text: input.note }, wake);

          return c.json(await detailOf(c.env.access, taken), 200);
        }
        // Declining a big one closes its GitHub issue as whoever declines it.
        await devDecide(request.number, {
          ...input,
          by: session.login,
          ...(input.decision === 'deploy' || input.decision === 'decline' ? { token: session.token } : {}),
        });
        const decided = (await getRequest(request.number))!;
        return c.json(await detailOf(c.env.access, decided), 200);
      })
  );
}

// GET  /api/portal-admin                   the accounts, and the apps that can be granted
// POST /api/portal-admin/users             { email, name, grants, dailyLimit? }: creates one and emails the invitation
// POST /api/portal-admin/users/<id>        { name?, grants?, dailyLimit?, disabled? }
// POST /api/portal-admin/users/<id>/link   emails a new link to set the password
// The fields are checked by portal/admin.ts, with what's wrong in words.
export function portalAdminRoutes() {
  const account = anyObject();
  const json = () => jsonBody(64 * 1024, 'se espera JSON');
  const ctx = async (admin: string): Promise<PortalAdminContext> => ({
    url: config.portal.url,
    enabled: missingPortalConfig(config.portal).length === 0,
    dailyLimit: config.portal.dailyLimit,
    dashboardUrl: config.dashboard.url,
    requestsInDashboard: config.requestsInDashboard,
    entries: await loadRepos(),
    admin,
  });
  return new Hono<DashboardEnv>()
    .onError(onError)
    .use('*', adminsOnly('solo los administradores del tablero manejan las cuentas del portal'), onlyJson)
    .get('/', async (c) => c.json(await portalAdminView(await ctx(c.env.session.login)), 200))
    .post('/users', json(), account, async (c) => c.json(await createAccount(await ctx(c.env.session.login), c.req.valid('json')), 200))
    .post('/users/:id/link', async (c) => c.json(await sendAccountLink(await ctx(c.env.session.login), c.req.param('id')), 200))
    .post('/users/:id', json(), account, async (c) => c.json(await editAccount(await ctx(c.env.session.login), c.req.param('id'), c.req.valid('json')), 200));
}

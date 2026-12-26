import { Hono } from 'hono';
import { z } from 'zod';
import { CLICK_KINDS, recordClickTiming } from '@platform/timing.js';
import { HISTORY_DAYS, itemKey } from '@platform/agents/runs.js';
import { TASK_SKILL } from '@platform/agents/skills.js';
import type { Wake } from './types.js';
import { repoGithub } from './github.js';
import { itemRunKeys } from './list.js';
import { getDb } from '@platform/db/db.js';
import { listCommands } from '@platform/commands/store.js';
import { chatOriginOf } from '@domains/chat/actions/origin.js';
import { createIssueFor } from './create-issue.js';
import { runChoicesOf } from '@domains/workspaces/run-choices.js';
import { touchSeen } from '@domains/access/team.js';
import { NO_SCOPE } from '@domains/access/workspace-scope.js';
import { refusal, visibleRepos, visibleRuns } from '@domains/access/visible.js';
import { can } from '@domains/access/team.js';
import { trackerQueues } from './tracker.js';
import { searchTrackers } from './search.js';
import { anyObject, body, jsonBody, onError, onlyJson, repoParam } from '@platform/http/middleware.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { detail, lookAt, snapshot, todayWithCycles, warmFiles, workRef } from './service.js';
import { actionsRoutes } from './routes/actions.js';
import { branchesRoutes } from './routes/branches.js';
import { decisionRoutes } from './routes/decision.js';
import { itemExplorationRoutes } from './routes/exploration.js';
import { filesRoutes } from './routes/files.js';
import { repoFilesRoutes } from './routes/repo-files.js';
import { previewVarsRoutes } from './routes/preview-vars.js';
import { presentationRoutes } from './routes/presentation.js';
import { findingsRoutes } from './routes/findings.js';
import { companionRoutes } from './routes/companion.js';
import { commitsRoutes } from './routes/commits.js';
import { MAX_BODY, NO_ITEM } from './routes/shared.js';

// The dashboard's heart (#65), in Hono (#235, stage 6) — server/
// apps/api/routes.ts mounts them:
//   GET  /api/snapshot                       the sidebar and the status bar
//   GET  /api/today                          the last 12 hours' runs, the day's totals and the week's, and each repo's Linear cycle (#101)
//   GET  /api/search?q=                      what each workspace's tracker finds for the sidebar's search (#501)
//   POST /api/timings                        how long a click took to show its result, as the page measured it (#368)
//   POST /api/repos/<owner>/<repo>/issues    a new issue, as the person, and what to do with it (#100); in the workspace's tracker when it isn't GitHub
//   GET  /api/repos/<owner>/<repo>/files?sha= every file of the repository at a commit (#1146)
//   GET  /api/repos/<owner>/<repo>/files/content?sha=&path= one of them, whole
//   GET  /api/items/<id>                     one item's runs (14 days)
//   GET  /api/items/<id>/detail              its issue and PR from GitHub, with its comments and what can be asked of it (#85)
//   POST /api/items/<id>/look                someone opened it, or came back to it: read again from its source if that's due
//   GET  /api/items/<id>/files               its PR's changed files and review threads, as "Files changed" (#111)
//   GET  /api/items/<id>/files/content?path= one of those files at the PR's head, for the lines around its hunks
//   GET  /api/items/<id>/run-files?seen=     what its run going on has changed so far, not in its PR yet (#1345)
//   GET  /api/items/<id>/files/mine          the person's own: the files they marked as viewed, and their pending review
//   GET  /api/items/<id>/exploration         an exploration PR's findings and their threads, to review them (#93)
//   POST /api/items/<id>/actions             asks for one of those (items/actions.ts)
//   POST /api/items/<id>/agent               its work goes on with another agent of its workspace, its own out of quota
//   POST /api/items/<id>/comment             a comment on its issue or its PR, as the person
//   POST /api/items/<id>/decision            on a PR ronin opened: approve and merge it, ask for an adjustment, or close it, as the person (#195)
//   POST /api/items/<id>/files/actions       a comment, a reply, resolving a thread, marking a file viewed, the review, as the person
//   POST /api/items/<id>/exploration/<what>  on its findings: actions on one, a general comment, the approval, as the person
//   GET  /api/items/<id>/files/questions     what's asked of its PR's companion about selected lines, and the answers (#898)
//   POST /api/items/<id>/files/questions     one more, answered by the companion
//   POST /api/items/<id>/files/watch         Archivos is open: the companion stays up
//   GET  /api/items/<id>/commits             its PR's commits, and the ones asked of the companion not sent yet (#946)
//   GET  /api/items/<id>/commits/files?ref=  what one of those changed, or the unsent ones together (ref=unsent)
//   GET  /api/items/<id>/preview-vars        the names of its preview's variables, and the ones its repository suggests (#1162)
//   POST /api/items/<id>/preview-vars        gives or removes some: the only place their values come in, and none goes out
// An item's id is "<owner>/<repo>#<n>", or "<repo>:<task>:<label>" for a run
// about neither; URI-encoded as one segment.
//
// Each group of an item's routes lives in routes/ (files, presentation,
// companion, actions, decision, exploration), mounted by itemsRoutes with .route() so
// their types reach DashboardApi.

// How long the board waits for a repo's read of GitHub when the base has
// none yet: past it, it shows what ronin has, and the next poll the rest.
const FIRST_READ_WAIT_MS = 1000;

// `wake`: starts the run of a delegated new issue now (personal mode, #503).
export function boardRoutes({ wake }: { wake?: Wake } = {}) {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .get('/snapshot', async (c) => {
        await touchSeen(c.env.session.login);
        return c.json(
          { ...(await snapshot(c.env.access, c.env.session.login, { firstWaitMs: FIRST_READ_WAIT_MS })), workspaces: c.env.scope ?? NO_SCOPE },
          200,
        );
      })
      .get('/today', async (c) => c.json(await todayWithCycles(c.env.access), 200))
      // The issues of another tracker (Linear) that can be delegated, by workspace (#501, B6d).
      .get('/tracker', async (c) => {
        const repos = (await visibleRepos(c.env.access)).filter((r) => can(c.env.access, r.productRepo, 'acciones'));
        return c.json({ queues: await trackerQueues(repos) }, 200);
      })
      // What each workspace's tracker finds for the sidebar's search (#501, step 3).
      .get('/search', async (c) => {
        const q = (c.req.query('q') ?? '').slice(0, 200);
        return c.json({ groups: await searchTrackers(await visibleRepos(c.env.access), q) }, 200);
      })
      // { what, ms }: only the kinds the page measures, and a sane time.
      .post(
        '/timings',
        onlyJson,
        jsonBody(1024, 'falta el tiempo'),
        body(
          z.object({
            what: z.enum(CLICK_KINDS),
            ms: z
              .number()
              .min(0)
              .max(10 * 60_000),
          }),
        ),
        (c) => {
          const { what, ms } = c.req.valid('json');
          recordClickTiming(what, ms);
          return c.json({}, 200);
        },
      )
      .post('/repos/:owner/:name/issues', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const repo = repoParam(c);
        const entry = (await visibleRepos(c.env.access)).find((r) => r.productRepo === repo);
        if (!entry) return c.json({ error: 'ese repositorio no está en el tablero' }, 404);
        const refused = refusal(c, c.env.access, repo, 'acciones');
        if (refused) return refused;
        const { after: _after, app: _app, ...created } = await createIssueFor(c.env.session, entry, c.req.valid('json'), wake);

        return c.json(created, 200);
      })
      // What Nuevo issue offers to delegate it with (#1137): as Delegar a ronin, of the repo.
      .get('/repos/:owner/:name/run-choices', async (c) => {
        const repo = repoParam(c);
        if (!(await visibleRepos(c.env.access)).some((r) => r.productRepo === repo)) return c.json({ error: 'ese repositorio no está en el tablero' }, 404);
        const refused = refusal(c, c.env.access, repo, 'acciones');
        if (refused) return refused;

        return c.json(await runChoicesOf(repo), 200);
      })
      .route('/', repoFilesRoutes())
  );
}

// `wake`: starts the run of an issue or PR now (the job queue, apps/api/routes.ts).
export function itemsRoutes({ wake }: { wake?: Wake } = {}) {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      // An issue ronin manages can have no runs in that window: an empty list.
      // Its slices' PR runs are its own too (itemRunKeys), as in the sidebar.
      .get('/:id', async (c) => {
        const id = c.req.param('id');
        const runs = await visibleRuns(c.env.access, HISTORY_DAYS);
        // A work of another tracker (`<workspace>/ENG-12`) is found by its repo's works.
        const entry = (await visibleRepos(c.env.access)).find((repo) => id.startsWith(`${repo.productRepo}#`)) ?? (await workRef(c.env.access, id))?.entry;
        if (!entry && !runs.some((run) => itemKey(run) === id)) return c.json({ error: 'no existe ese ítem' }, 404);
        const keys = itemRunKeys(id, entry ? await repoGithub(entry) : undefined);
        // What was asked of ronin from the tablero (#446) on its issue and its PR.
        const db = getDb();
        const numbers = entry
          ? keys.flatMap((key) => (key.startsWith(`${entry.productRepo}#`) ? [Number(key.slice(entry.productRepo.length + 1))] : [])).filter(Number.isInteger)
          : [];
        const commands = entry ? await listCommands(db, entry.productRepo, numbers) : [];
        // The workspace's conversation it was created from (#1146), only to whose it is.
        const origin = entry ? await chatOriginOf(db, id, c.env.session.login) : null;

        // With the skill each one ran, which its transcript names.
        const own = runs
          .filter((run) => keys.includes(itemKey(run)))
          .map((run) => ({ ...run, ...(run.taskType in TASK_SKILL ? { skill: TASK_SKILL[run.taskType] } : {}) }));

        return c.json({ id, runs: own, commands, ...(origin ? { origin } : {}) }, 200);
      })
      .get('/:id/detail', async (c) => {
        const found = await detail(c.env.access, c.req.param('id'), c.env.session.login);
        if (found) warmFiles(c.env.access, c.req.param('id'), c.env.session);
        return found ? c.json(found, 200) : c.json(NO_ITEM, 404);
      })
      // { why }: answers once what was due is read, for the page to ask for it.
      .post('/:id/look', onlyJson, jsonBody(1024, 'falta el motivo'), body(z.object({ why: z.enum(['open', 'focus']) })), async (c) => {
        const looked = await lookAt(c.env.access, c.req.param('id'), c.req.valid('json').why);
        return looked ? c.json(looked, 200) : c.json(NO_ITEM, 404);
      })
      .route('/', filesRoutes({ wake }))
      .route('/', presentationRoutes())
      .route('/', findingsRoutes())
      .route('/', companionRoutes())
      .route('/', commitsRoutes())
      .route('/', itemExplorationRoutes({ wake }))
      .route('/', actionsRoutes({ wake }))
      .route('/', branchesRoutes())
      .route('/', previewVarsRoutes())
      .route('/', decisionRoutes({ wake }))
  );
}

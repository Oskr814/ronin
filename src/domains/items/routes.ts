import { sameLogin } from '@platform/github/login.js';
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { config } from '@platform/config/config.js';
import { CLICK_KINDS, recordClickTiming } from '@platform/timing.js';
import { log } from '@platform/logger.js';
import { dropCloseNote, noteClosing, requestBehind } from '../portal/follow.js';
import { ActionError, delegateIssue, listActions, NOT_PLANNED, REASON_FOR_REQUEST, recordIssueAnswers, runAction, runComment } from './actions.js';
import { issueResource } from '@platform/locks/locks.js';
import { HISTORY_DAYS, itemKey } from '../runs/data.js';
import { runDecision } from './decision.js';
import { addDetailComment, expireDetails, refIssue, refNumbers, type ItemRef, type WorkItemRef } from './detail.js';
import { expireExploration } from '../explorations/review.js';
import { runApprove, runFindingCardAction, runFindingDecision, runGeneralComment } from '../explorations/review-actions.js';
import { expirePersonFiles, fileContent, knownPending, personFiles } from './files.js';
import { runFilesAction } from './files-actions.js';
import { expireItem } from './freshness.js';
import { expireGithub, repoGithub, updateGithub } from './github.js';
import { itemRunKeys } from './list.js';
import type { Wake } from './decision.js';
import { getDb } from '@platform/db/db.js';
import {
  askQuestion,
  codeRuns,
  getPresentation,
  launchAnswerWorker,
  launchPresentWorker,
  latestPresentation,
  listQuestions,
  listReviewed,
  MAX_QUESTION,
  requestPresentation,
  setReviewed,
} from '../presentations/index.js';
import { listCommands } from '@platform/commands/store.js';
import { repoLinear } from './linear.js';
import { createFromDashboard, createInTracker, creationKey, parseNewIssue, repoApps } from './new-issue.js';
import { otherTracker } from '@domains/model/tracker-work.js';
import { touchSeen } from '../access/team.js';
import { NO_SCOPE } from '../access/workspace-scope.js';
import { PERM_REFUSAL, refusal, visibleRepos, visibleRuns } from '../access/visible.js';
import { can } from '../access/team.js';
import { runPendingAction, trackerQueues } from './tracker.js';
import { branchIdOf } from '../slices/stack.js';
import { anyObject, body, jsonBody, onError, onlyJson, repoParam } from '@platform/http/middleware.js';
import type { DashboardEnv } from '../access/http.js';
import {
  closingRef,
  detail,
  exploration,
  explorationContext,
  explorationPedidos,
  filesContext,
  itemContext,
  snapshot,
  todayWithCycles,
  warmFiles,
  workRef,
} from './service.js';
import { install } from '@platform/config/reach.js';
import { DomainError } from '@platform/errors.js';

// The dashboard's heart (#65), in Hono (#235, stage 6) — server/
// apps/api/routes.ts mounts them:
//   GET  /api/snapshot                       the sidebar and the status bar
//   GET  /api/today                          the last 12 hours' runs, the day's totals and the week's, and each repo's Linear cycle (#101)
//   POST /api/timings                        how long a click took to show its result, as the page measured it (#368)
//   POST /api/repos/<owner>/<repo>/issues    a new issue, as the person, and what to do with it (#100); in the workspace's tracker when it isn't GitHub
//   GET  /api/items/<id>                     one item's runs (14 days)
//   GET  /api/items/<id>/detail              its issue and PR from GitHub, with its comments and what can be asked of it (#85)
//   GET  /api/items/<id>/files               its PR's changed files and review threads, as "Files changed" (#111)
//   GET  /api/items/<id>/files/content?path= one of those files at the PR's head, for the lines around its hunks
//   GET  /api/items/<id>/files/mine          the person's own: the files they marked as viewed, and their pending review
//   GET  /api/items/<id>/exploration         an exploration PR's findings and their threads, to review them (#93)
//   POST /api/items/<id>/actions             asks for one of those (items/actions.ts)
//   POST /api/items/<id>/comment             a comment on its issue or its PR, as the person
//   POST /api/items/<id>/decision            on a PR ronin opened: approve and merge it, ask for an adjustment, or close it, as the person (#195)
//   POST /api/items/<id>/files/actions       a comment, a reply, resolving a thread, marking a file viewed, the review, as the person
//   POST /api/items/<id>/exploration/<what>  on its findings: actions on one, a general comment, the approval, as the person
// An item's id is "<owner>/<repo>#<n>", or "<repo>:<task>:<label>" for a run
// about neither; URI-encoded as one segment.

const NO_ITEM = { error: 'ese ítem no es un issue ni un pull request de un repositorio de ronin' };
const NO_PR = { error: 'ese ítem no tiene un pull request de un repositorio de ronin' };
const NO_EXPLORATION = { error: 'ese ítem no es un pull request de exploración abierto de un repositorio de ronin' };
const MAX_BODY = 16 * 1024;
// The actions that close an issue, which a portal request's person hears
// about with its reason; and the ones that change the sidebar's list.
const CLOSING = new Set(['close-issue', 'finish-work', 'discard-work']);
const CHANGES_LIST = new Set(['assign', 'close-issue', 'finish-work', 'discard-work', 'unblock', 'rerun-checks']);

// A change only as JSON: a form from another site can't send it, on top of
// tailnet.ts's Origin check.

// After a write (#368), what it changed is read again right away
// (freshness.ts, expireItem). Only the item's numbers: the other items of the
// repo stay.
const numbersOf = (ref: ItemRef) => refNumbers(ref);

const PENDING_ACTIONS = new Set(['assign', 'explore']);

// What's done to an issue of another tracker that ronin doesn't have yet
// (#699), from its page: in the repo picked among its workspace's (the
// item's, otherwise), then started now. Only what its Acciones offer.
async function askPending(
  env: DashboardEnv['Bindings'],
  ctx: NonNullable<Awaited<ReturnType<typeof itemContext>>>,
  asked: { action: string; text?: unknown; app?: unknown; repo?: string },
  wake: Wake | undefined,
) {
  const ref = ctx.ref as WorkItemRef & { pending: NonNullable<WorkItemRef['pending']> };
  const repo = asked.repo ?? ctx.entry.productRepo;
  const entry = ref.pending.repos.includes(repo) ? (await visibleRepos(env.access)).find((r) => r.productRepo === repo) : undefined;
  if (!entry) throw new ActionError(`${repo} no es un repositorio de ese workspace.`);
  if (!can(env.access, repo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });
  const apps = await repoApps(entry);
  const action = listActions(ref, ctx.gh, ctx.detail, env.session.login, apps).find((a) => a.id === asked.action);
  if (!action || action.opens || (asked.repo !== undefined && asked.repo !== ctx.entry.productRepo && !action.repos))
    throw new ActionError('Esa acción no está disponible para este ítem ahora.');
  const app = typeof asked.app === 'string' ? asked.app : '';
  if (action.apps && !action.apps.includes(app)) throw new ActionError(`Falta la aplicación: una de ${action.apps.join(', ')}.`);
  const text = typeof asked.text === 'string' ? asked.text.trim().replace(/\s+/g, ' ').slice(0, 2000) : '';
  const done = await runPendingAction(entry, ref, env.session.login, action, { ...(app ? { app } : {}), ...(text ? { text } : {}) });
  if (!done.existing)
    await (wake ?? (async () => {}))(repo, [issueResource(branchIdOf(done.key))], action.id === 'assign' ? ['assign', 'issues'] : ['issue-commands']).catch(
      (error) => log.error(`tablero: no se pudo arrancar ${done.key} enseguida; lo toma el próximo tick`, error),
    );
  expireGithub(repo);
  return done;
}

// `wake`: starts the run of a delegated new issue now (personal mode, #503).
export function boardRoutes({ wake }: { wake?: Wake } = {}) {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      .get('/snapshot', async (c) => {
        await touchSeen(c.env.session.login);
        return c.json({ ...(await snapshot(c.env.access, c.env.session.login)), workspaces: c.env.scope ?? NO_SCOPE }, 200);
      })
      .get('/today', async (c) => c.json(await todayWithCycles(c.env.access), 200))
      // The issues of another tracker (Linear) that can be delegated, by workspace (#501, B6d).
      .get('/tracker', async (c) => {
        const repos = (await visibleRepos(c.env.access)).filter((r) => can(c.env.access, r.productRepo, 'acciones'));
        return c.json({ queues: await trackerQueues(repos) }, 200);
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
        if (!entry) return c.json({ error: 'ese repositorio no está en ronin' }, 404);
        const refused = refusal(c, c.env.access, repo, 'acciones');
        if (refused) return refused;
        const raw = c.req.valid('json');
        const personal = install().takes === 'delegated';
        const tracker = await otherTracker(entry.productRepo);
        const apps = await repoApps(entry);
        if (tracker) {
          // Its planning is read only when a project or a cycle was chosen.
          const chosen = Boolean(raw.projectId || raw.cycleId);
          const planning = chosen && tracker.issues.capabilities.planning ? await tracker.issues.planning?.() : undefined;
          const issue = parseNewIssue(raw, apps, { planning, personal, tracker: true });
          const created = await createInTracker(entry, tracker, c.env.session.login, issue, creationKey(c.env.session.login, raw.key));
          if (issue.after !== 'none')
            await (wake ?? (async () => {}))(
              entry.productRepo,
              [issueResource(branchIdOf(created.key))],
              issue.after === 'assign' ? ['assign', 'issues'] : ['issue-commands'],
            ).catch((error) => log.error(`tablero: no se pudo arrancar ${created.key} enseguida; lo toma el próximo tick`, error));
          // Its work is listed by the next read of the repo.
          expireGithub(entry.productRepo);
          return c.json(created, 200);
        }

        const linear = await repoLinear(entry, await repoGithub(entry));
        const issue = parseNewIssue(raw, apps, { planning: linear?.planning, personal });
        // Delegated as from the issue's Acciones (B5c), and started now.
        const delegate = async (number: number) => {
          await delegateIssue(entry, number, c.env.session.login);
          await (wake ?? (async () => {}))(entry.productRepo, [issueResource(number)], ['assign', 'issues']).catch((error) =>
            log.error(`tablero: no se pudo despertar #${number}; lo toma el próximo tick`, error),
          );
        };
        const created = await createFromDashboard(entry, c.env.session, issue, config.githubLogin, delegate);
        // Listed right away, so it can be opened; the read that follows brings the rest.
        updateGithub(entry.productRepo, (gh) => ({
          ...gh,
          openIssues: [
            { number: created.number, title: issue.title, url: created.url, labels: [] },
            ...gh.openIssues.filter((i) => i.number !== created.number),
          ],
        }));
        expireGithub(entry.productRepo);
        return c.json(created, 200);
      })
  );
}

type FilesCtx = NonNullable<Awaited<ReturnType<typeof filesContext>>>;

// Who wrote a PR's code, for its presentation and its questions (#479):
// ronin's own is told from the runs that wrote it, its issue's and its own.
async function writtenBy(access: DashboardEnv['Bindings']['access'], ctx: FilesCtx): Promise<{ runIds: string[]; issueNumber?: number }> {
  const repo = ctx.entry.productRepo;
  const gh = await repoGithub(ctx.entry);
  const issueNumber = gh?.prIssue[ctx.prNumber];
  const own = sameLogin(ctx.files.author, config.githubLogin);
  const keys = own ? [...itemRunKeys(`${repo}#${issueNumber ?? ctx.prNumber}`, gh), `${repo}#${ctx.prNumber}`] : [];
  const runIds = own ? codeRuns((await visibleRuns(access, HISTORY_DAYS)).filter((run) => keys.includes(itemKey(run)))) : [];
  return { runIds, ...(issueNumber !== undefined ? { issueNumber } : {}) };
}

// A part of the PR's presentation, as the tablero names it.
function partRef(ctx: FilesCtx, given: Record<string, unknown>) {
  const { headSha, path, part } = given;
  if (typeof headSha !== 'string' || !/^[0-9a-f]{7,40}$/.test(headSha) || typeof path !== 'string' || !Number.isInteger(part) || (part as number) < 0)
    return null;
  return { repo: ctx.entry.productRepo, pr: ctx.prNumber, headSha, path, part: part as number };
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
        const commands = db && entry ? await listCommands(db, entry.productRepo, numbers) : [];
        return c.json({ id, runs: runs.filter((run) => keys.includes(itemKey(run))), commands }, 200);
      })
      .get('/:id/detail', async (c) => {
        const found = await detail(c.env.access, c.req.param('id'), c.env.session.login);
        if (found) warmFiles(c.env.access, c.req.param('id'), c.env.session);
        return found ? c.json(found, 200) : c.json(NO_ITEM, 404);
      })
      .get('/:id/files', async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        return ctx ? c.json({ pr: ctx.prNumber, ...ctx.files }, 200) : c.json(NO_PR, 404);
      })
      // Only a file the PR changes, so the endpoint can't read just anything from the repo.
      // The query typed, for the client: the path is checked below.
      .get('/:id/files/content', zValidator('query', z.object({ path: z.string().optional() })), async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const path = c.req.valid('query').path ?? '';
        const file = ctx.files.files.find((f) => f.path === path);
        if (!file || file.status === 'removed' || !ctx.files.headSha) return c.json({ error: 'el pull request no cambia ese archivo' }, 404);
        try {
          const text = await fileContent(ctx.entry, ctx.files.headSha, path);
          if (text === null) return c.json({ error: 'el archivo es demasiado grande para mostrarlo entero' }, 413);
          return c.json({ sha: ctx.files.headSha, text }, 200);
        } catch (error) {
          return c.json({ error: `GitHub no respondió: ${(error as Error).message.split('\n')[0]}` }, 502);
        }
      })
      // Each person's own: read with their token, cached per person (files.ts).
      .get('/:id/files/mine', async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const { token, login } = c.env.session;
        const { viewed, review } = await personFiles(token, login, ctx.entry.productRepo, ctx.prNumber);
        return c.json({ viewed, review }, 200);
      })
      // Its presentation (#479): the head's, or the last one made; null if
      // none was asked for, or without a database to keep it.
      .get('/:id/files/presentation', async (c) => {
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const db = getDb();
        const repo = ctx.entry.productRepo;
        const presentation = db && ctx.files.headSha ? await latestPresentation(db, repo, ctx.prNumber, ctx.files.headSha) : null;
        // What's been asked about its parts, and what this person found convincing.
        const [questions, reviewed] =
          db && presentation
            ? await Promise.all([
                listQuestions(db, repo, ctx.prNumber, presentation.headSha),
                listReviewed(db, repo, ctx.prNumber, presentation.headSha, c.env.session.login),
              ])
            : [[], []];
        return c.json({ headSha: ctx.files.headSha, presentation, questions, reviewed }, 200);
      })
      // { again? }: the head's, made by its worker; again, made over.
      .post('/:id/files/presentation', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        const db = getDb();
        if (!db) return c.json({ error: 'presentar un pull request necesita la base de datos de ronin' }, 409);
        if (!ctx.files.headSha) return c.json({ error: `GitHub no respondió: ${ctx.files.error ?? 'sin la cabeza del pull request'}` }, 502);
        const repo = ctx.entry.productRepo;
        const { row, existing } = await requestPresentation(db, {
          repo,
          pr: ctx.prNumber,
          headSha: ctx.files.headSha,
          by: c.env.session.login,
          again: given.again === true,
        });
        if (!existing) {
          const { runIds, issueNumber } = await writtenBy(c.env.access, ctx);
          launchPresentWorker({ repo, pr: ctx.prNumber, headSha: ctx.files.headSha, runIds, ...(issueNumber !== undefined ? { issueNumber } : {}) });
          log.info(`tablero: ${c.env.session.login} pidió presentar ${repo}#${ctx.prNumber} (${ctx.files.headSha.slice(0, 7)}, ${runIds.length} corridas)`);
        }
        return c.json({ presentation: row }, 200);
      })
      // { headSha, path, part, question }: asked about one part of the presentation, answered by ronin.
      .post('/:id/files/presentation/questions', onlyJson, jsonBody(MAX_BODY, 'falta la pregunta'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        const db = getDb();
        if (!db) return c.json({ error: 'preguntar necesita la base de datos de ronin' }, 409);
        const at = partRef(ctx, given);
        const question = typeof given.question === 'string' ? given.question.trim() : '';
        if (!at || !question || question.length > MAX_QUESTION)
          return c.json({ error: !at ? 'falta la parte' : `la pregunta va vacía o pasa de ${MAX_QUESTION} caracteres` }, 400);
        const presentation = await getPresentation(db, at);
        if (!presentation?.data?.files.find((f) => f.path === at.path)?.parts[at.part]) return c.json({ error: 'esa parte no está en la presentación' }, 404);
        const asked = await askQuestion(db, at, question, c.env.session.login);
        const { runIds, issueNumber } = await writtenBy(c.env.access, ctx);
        launchAnswerWorker({
          repo: at.repo,
          questionId: asked.id,
          runIds: presentation.source === 'run' ? runIds : [],
          ...(issueNumber !== undefined ? { issueNumber } : {}),
        });
        log.info(`tablero: ${c.env.session.login} preguntó sobre ${at.repo}#${at.pr} ${at.path} (parte ${at.part + 1})`);
        return c.json({ question: asked }, 200);
      })
      // { headSha, path, part, on }: "Me convence", only the person's.
      .post('/:id/files/presentation/reviewed', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        const db = getDb();
        if (!db) return c.json({ error: 'marcar una parte necesita la base de datos de ronin' }, 409);
        const at = partRef(ctx, given);
        if (!at) return c.json({ error: 'falta la parte' }, 400);
        await setReviewed(db, at, c.env.session.login, given.on !== false);
        return c.json({ reviewed: await listReviewed(db, at.repo, at.pr, at.headSha, c.env.session.login) }, 200);
      })
      .get('/:id/exploration', async (c) => {
        const found = await exploration(c.env.access, c.req.param('id'));
        return found ? c.json(found, 200) : c.json(NO_EXPLORATION, 404);
      })

      // { action, text?, app?, repo? }
      .post(
        '/:id/actions',
        onlyJson,
        jsonBody(MAX_BODY, 'falta la acción'),
        body(
          z.object({
            action: z.string({ error: 'falta la acción' }),
            text: z.unknown().optional(),
            app: z.unknown().optional(),
            repo: z.string().max(200).optional(),
          }),
        ),
        async (c) => {
          const { action, text, app, repo } = c.req.valid('json');
          const ctx = await itemContext(c.env.access, c.req.param('id'));
          if (!ctx) return c.json(NO_ITEM, 404);
          const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
          if (refused) return refused;
          if (ctx.ref.kind === 'work' && ctx.ref.pending) return c.json(await askPending(c.env, ctx, { action, text, app, repo }, wake), 200);
          // One the model has that nobody delegated: delegated, a spec or an exploration asked, the same way, in its repo.
          if (
            ctx.ref.kind === 'work' &&
            PENDING_ACTIONS.has(action) &&
            listActions(ctx.ref, ctx.gh, ctx.detail, c.env.session.login, await repoApps(ctx.entry)).some((a) => a.id === action)
          ) {
            const pending = { workspace: ctx.ref.id.split('/')[0], repos: [ctx.entry.productRepo] };
            return c.json(await askPending(c.env, { ...ctx, ref: { ...ctx.ref, pending } }, { action, text, app }, wake), 200);
          }
          // Closing a portal request's issue with a reason: the person gets it
          // too, as when its PR is closed from the tablero (the decision).
          const reason = typeof text === 'string' ? text.trim() : '';
          if (NOT_PLANNED.has(action) && ctx.ref.kind !== 'pr' && !reason && (await requestBehind(ctx.entry.productRepo, closingRef(ctx.ref))))
            return c.json({ error: REASON_FOR_REQUEST }, 400);
          const noted =
            CLOSING.has(action) && ctx.ref.kind !== 'pr' && reason
              ? await noteClosing(
                  ctx.entry.productRepo,
                  ctx.ref.kind === 'work' ? { work: ctx.ref.tracker.id } : { issue: ctx.ref.number },
                  reason,
                  c.env.session.login,
                )
              : null;
          try {
            const done = await runAction(
              ctx.entry,
              ctx.ref,
              ctx.gh,
              ctx.detail,
              c.env.session,
              action,
              text,
              undefined,
              await repoApps(ctx.entry),
              app,
              undefined,
              wake,
            );
            // The next read shows the comment and whatever the action changed.
            expireItem(ctx.entry.productRepo, numbersOf(ctx.ref), { files: false });
            // Taken, it moves to ronin's issues; closed, it leaves the list; its checks, running again.
            if (CHANGES_LIST.has(action)) expireGithub(ctx.entry.productRepo);
            return c.json(done, 200);
          } catch (error) {
            if (noted !== null) await dropCloseNote(noted).catch((e) => log.error(`tablero: no se pudo quitar el motivo del pedido P-${noted}`, e));
            throw error;
          }
        },
      )

      // { text }: the answers to an issue's questions (#661), kept in ronin.
      .post('/:id/answers', onlyJson, jsonBody(MAX_BODY, 'faltan las respuestas'), body(z.object({ text: z.unknown() })), async (c) => {
        const ctx = await itemContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_ITEM, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        const issue = ctx.ref.kind === 'issue' ? ctx.ref.number : ctx.ref.kind === 'pr' ? ctx.ref.issue : undefined;
        if (issue === undefined) return c.json({ error: 'Este ítem no tiene un issue de GitHub.' }, 400);
        return c.json(await recordIssueAnswers(ctx.entry, issue, c.env.session.login, c.req.valid('json').text), 200);
      })

      // { on: issue | pr, text }
      .post(
        '/:id/comment',
        onlyJson,
        jsonBody(MAX_BODY, 'falta el comentario'),
        body(z.object({ on: z.enum(['issue', 'pr'], { error: 'falta dónde comentar' }), text: z.unknown() })),
        async (c) => {
          const { on, text } = c.req.valid('json');
          const ctx = await itemContext(c.env.access, c.req.param('id'));
          if (!ctx) return c.json(NO_ITEM, 404);
          const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
          if (refused) return refused;
          const { url, comment, number } = await runComment(ctx.entry, ctx.detail, c.env.session, on, text);
          // In the conversation right away; the read that follows confirms it.
          addDetailComment(ctx.entry.productRepo, number, comment);
          expireDetails(ctx.entry.productRepo, number);
          return c.json({ url }, 200);
        },
      )

      // { decision: approve | adjust | adjust-line | close | answer | notes, text?, closeIssue?, path?, subject?, side?, line?, startLine?, notes? }
      .post('/:id/decision', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const id = c.req.param('id');
        const [ctx, files] = await Promise.all([itemContext(c.env.access, id), filesContext(c.env.access, id)]);
        if (!ctx?.detail.pr || !files) return c.json(NO_PR, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        const issueNumber = refIssue(ctx.ref);
        // Closing it with its issue: the reason also goes to whoever asked for
        // it in the portal, kept before GitHub hears of it (follow.ts).
        const reason = typeof given.text === 'string' ? given.text.trim() : '';
        const noted =
          given.decision === 'close' && given.closeIssue === true && reason
            ? await noteClosing(ctx.entry.productRepo, { issue: issueNumber, pr: files.prNumber }, reason, c.env.session.login)
            : null;
        try {
          const pending = await knownPending(c.env.session, ctx.entry.productRepo, files.prNumber);
          const done = await runDecision(
            ctx.entry,
            { prNumber: files.prNumber, ...(issueNumber !== undefined ? { issueNumber } : {}), files: files.files, pr: ctx.detail.pr, pending },
            c.env.session,
            given,
            config.githubLogin,
            wake,
          );
          // Its review, its comments, its state: all of it on the page and in the sidebar.
          expireItem(ctx.entry.productRepo, [...numbersOf(ctx.ref), files.prNumber]);
          // Without a pending review the decision left the person's own as it was: read again without making them wait.
          expirePersonFiles(c.env.session.login, ctx.entry.productRepo, files.prNumber, { wait: pending !== null });
          expireGithub(ctx.entry.productRepo);
          return c.json(done, 200);
        } catch (error) {
          if (noted !== null) await dropCloseNote(noted).catch((e) => log.error(`tablero: no se pudo quitar el motivo del pedido P-${noted}`, e));
          throw error;
        }
      })

      // { action: comment | reply | resolve | viewed | pending-… | submit, … }
      .post('/:id/files/actions', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await filesContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_PR, 404);
        // Marking a file as looked at is only the person's own.
        if (given.action !== 'viewed') {
          const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
          if (refused) return refused;
        }
        const done = await runFilesAction(
          ctx.entry,
          ctx.prNumber,
          ctx.files,
          c.env.session,
          given,
          config.githubLogin,
          await knownPending(c.env.session, ctx.entry.productRepo, ctx.prNumber),
        );
        // Whatever it was, it may be in the person's own: a viewed mark, their pending review.
        expirePersonFiles(c.env.session.login, ctx.entry.productRepo, ctx.prNumber);
        // A viewed mark and a pending review are only the person's; the rest changes what everyone reads.
        if (!(given.action === 'viewed' || given.review || String(given.action).startsWith('pending-'))) expireItem(ctx.entry.productRepo, [ctx.prNumber]);
        // An approval or a request for changes is on the PR's chips.
        if (given.action === 'submit') expireGithub(ctx.entry.productRepo);
        return c.json(done, 200);
      })

      // decision { ficha, decision: aprobar | rechazar | null, text? } on a finding (#446)
      .post('/:id/exploration/decision', onlyJson, jsonBody(MAX_BODY, 'falta la decisión'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const db = getDb();
        if (!db) return c.json({ error: 'sin base de datos: las decisiones van como comentarios' }, 404);
        const ctx = await explorationContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_EXPLORATION, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        return c.json(await runFindingDecision(db, ctx.entry, ctx.pr, ctx.review, c.env.session, given), 200);
      })
      // actions { action, ficha, text, redo? } on a finding, general { text }, approve { text? }
      .post('/:id/exploration/:what{actions|general|approve}', onlyJson, jsonBody(MAX_BODY, 'falta el pedido'), anyObject(), async (c) => {
        const given = c.req.valid('json');
        const ctx = await explorationContext(c.env.access, c.req.param('id'));
        if (!ctx) return c.json(NO_EXPLORATION, 404);
        const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
        if (refused) return refused;
        const what = c.req.param('what');
        // Straight to ronin (#446), with a database and a way to wake the PR's pass.
        const db = getDb();
        const ask = db && wake ? { db, wake } : undefined;
        const done =
          what === 'approve'
            ? await runApprove(
                ctx.entry,
                ctx.pr,
                ctx.review,
                c.env.session,
                given,
                undefined,
                db ? await explorationPedidos(db, ctx.entry.productRepo, ctx.pr.number) : [],
              )
            : what === 'general'
              ? await runGeneralComment(ctx.entry, ctx.pr, c.env.session, given, undefined, ask)
              : await runFindingCardAction(ctx.entry, ctx.pr, ctx.review, c.env.session, given, undefined, ask);
        expireExploration(ctx.entry.productRepo, ctx.pr.number, { wait: true });
        expireItem(ctx.entry.productRepo, [ctx.pr.number]);
        return c.json(done, 200);
      })
  );
}

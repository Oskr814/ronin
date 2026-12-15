import { Hono } from 'hono';
import { z } from 'zod';
import { log } from '@platform/logger.js';
import { issueResource } from '@platform/locks/locks.js';
import { DomainError } from '@platform/errors.js';
import { body, jsonBody, onError, onlyJson } from '@platform/http/middleware.js';
import { dropCloseNote, noteClosing, requestBehind } from '@domains/portal/close-note.js';
import type { DashboardEnv } from '@domains/access/types.js';
import { PERM_REFUSAL, refusal, visibleRepos } from '@domains/access/visible.js';
import { can } from '@domains/access/team.js';
import { branchIdOf } from '@domains/model/stack.js';
import { ActionError, listActions, NOT_PLANNED, REASON_FOR_REQUEST, recordIssueAnswers, runAction, runComment } from '../actions.js';
import type { Wake, WorkItemRef } from '../types.js';
import { addDetailComment, expireDetails } from '../detail.js';
import { expireItem } from '../freshness.js';
import { expireGithub } from '../github.js';
import { repoApps } from '@domains/runtime/manifest.js';
import { runPendingAction } from '../tracker.js';
import { checkBase } from '../actions/branches.js';
import { runLinkAction } from '../actions/link.js';
import { closingRef, itemContext } from '../service.js';
import { MAX_BODY, NO_ITEM, numbersOf } from './shared.js';

// The actions that close an issue, which a portal request's person hears
// about with its reason; and the ones that change the sidebar's list.
const CLOSING = new Set(['close-issue', 'finish-work', 'discard-work']);
const CHANGES_LIST = new Set(['assign', 'close-issue', 'finish-work', 'discard-work', 'unblock', 'rerun-checks', 'pause-work', 'resume-work']);

const PENDING_ACTIONS = new Set(['assign', 'explore']);

// What's done to an issue of another tracker that ronin doesn't have yet
// (#699), from its page: in the repo picked among its workspace's (the
// item's, otherwise), then started now. Only what its Acciones offer.
async function askPending(
  env: DashboardEnv['Bindings'],
  ctx: NonNullable<Awaited<ReturnType<typeof itemContext>>>,
  asked: { action: string; text?: unknown; app?: unknown; repo?: string; base?: string },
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
  // The branch it starts from (#1040), one the repo has.
  const base = action.id === 'assign' ? await checkBase(entry, asked.base) : undefined;
  const done = await runPendingAction(entry, ref, env.session.login, action, { ...(app ? { app } : {}), ...(text ? { text } : {}), ...(base ? { base } : {}) });
  if (!done.existing)
    await (wake ?? (async () => {}))(repo, [issueResource(branchIdOf(done.key))], action.id === 'assign' ? ['assign', 'issues'] : ['issue-commands']).catch(
      (error) => log.error(`tablero: no se pudo arrancar ${done.key} enseguida; lo toma el próximo tick`, error),
    );
  expireGithub(repo);
  return done;
}

// What's asked of an item: one of its actions, the answers to its issue's
// questions, a comment. `wake`: starts the run of an issue or PR now.
export function actionsRoutes({ wake }: { wake?: Wake } = {}) {
  return (
    new Hono<DashboardEnv>()
      .onError(onError)
      // { action, text?, app?, repo?, pr?, base? }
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
            // The pull request to link (#945), and the one it replaces or the one unlinked (#956).
            pr: z.number().int().positive().optional(),
            old: z.number().int().positive().optional(),
            // The branch Delegar a ronin starts from (#1040).
            base: z.string().max(255).optional(),
          }),
        ),
        async (c) => {
          const { action, text, app, repo, pr, old, base } = c.req.valid('json');
          const ctx = await itemContext(c.env.access, c.req.param('id'));
          if (!ctx) return c.json(NO_ITEM, 404);
          const refused = refusal(c, c.env.access, ctx.entry.productRepo, 'acciones');
          if (refused) return refused;
          // A pull request linked to the issue, replaced or unlinked (#945, #956): it moves to ronin's works, or its PR leaves the page.
          if (ctx.ref.kind === 'work' && (action === 'link-pr' || action === 'replace-pr' || action === 'unlink-pr')) {
            const done = await runLinkAction(ctx.entry, ctx.ref, ctx.gh, ctx.detail, c.env.session, action, { pr, old });
            expireItem(ctx.entry.productRepo, numbersOf(ctx.ref), { files: false });
            expireDetails(ctx.entry.productRepo);
            expireGithub(ctx.entry.productRepo);
            return c.json(done, 200);
          }
          if (ctx.ref.kind === 'work' && ctx.ref.pending) return c.json(await askPending(c.env, ctx, { action, text, app, repo, base }, wake), 200);
          // One the model has that nobody delegated: delegated, a spec or an exploration asked, the same way, in its repo.
          if (
            ctx.ref.kind === 'work' &&
            PENDING_ACTIONS.has(action) &&
            listActions(ctx.ref, ctx.gh, ctx.detail, c.env.session.login, await repoApps(ctx.entry)).some((a) => a.id === action)
          ) {
            const pending = { workspace: ctx.ref.id.split('/')[0], repos: [ctx.entry.productRepo] };
            return c.json(await askPending(c.env, { ...ctx, ref: { ...ctx.ref, pending } }, { action, text, app, base }, wake), 200);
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
              undefined,
              base,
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
  );
}

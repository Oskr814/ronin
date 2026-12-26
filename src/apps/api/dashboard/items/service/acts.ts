import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { log } from '@platform/logger.js';
import { issueResource } from '@platform/locks/locks.js';
import { can } from '@domains/access/team.js';
import { PERM_REFUSAL, visibleRepos } from '@domains/access/visible.js';
import type { Access, Session } from '@domains/access/types.js';
import { settleCards } from '@domains/chat/actions/store.js';
import { branchIdOf } from '@domains/model/stack.js';
import { dropCloseNote, noteClosing } from '@domains/portal/close-note.js';
import { ActionError, MAX_TEXT, NOT_PLANNED, REASON_FOR_REQUEST, runAction, runComment } from '../actions.js';
import { checkBase } from '../actions/branches.js';
import { checkRun, type AskedRun } from '../actions/run-choice.js';
import { isApproved, type DecideId } from '../actions/decide.js';
import { runLinkAction } from '../actions/link.js';
import { runDecision } from '../decision.js';
import { addDetailComment, expireDetails, expireWorkDetails, refIssue, refNumbers } from '../detail.js';
import { expirePersonFiles, knownPending } from '../files.js';
import { runFilesAction } from '../files-actions.js';
import { expireItem } from '../freshness.js';
import { expireGithub, mergedOnGithub } from '../github.js';
import { optimistically, type Shown } from '../optimistic.js';
import { pendingRepo, runPendingAction } from '../tracker.js';
import type { SeenIssue } from '../tracker-changes.js';
import { NO_ITEM, NO_PR } from '../routes/shared.js';
import type { ItemRef, Wake, WorkItemRef } from '../types.js';
import { filesContext, itemContext } from './context.js';
import { mustBeAsSeen } from './delegable.js';
import { actionsOf, mustOffer } from './detail.js';
import { refreshItem } from './refresh.js';

// What a person does on an item, the same from its page's buttons and from
// a card of the chat (#1081): the routes and the chat's actions call these.
// Done, the cards of the chat that asked for the same are done too
// (settleCards): the page's button did it.

export interface Person {
  session: Session;
  access: Access;
}

export function mayAct(person: Person, repo: string): void {
  if (!can(person.access, repo, 'acciones')) throw new DomainError(PERM_REFUSAL.acciones, { status: 403 });
}

const viewerOf = (person: Person) => ({ login: person.session.login, access: person.access });

// After a write, its page: its issue's and its PR's on GitHub, and its own if it's of another tracker.
function expirePage(repo: string, ref: ItemRef, extra: number[] = [], opts: { files?: boolean } = {}): void {
  expireItem(repo, [...refNumbers(ref), ...extra], opts);
  if (ref.kind === 'work') expireWorkDetails(ref.id);
}

// The pages a card of the chat may be on: the item's, its issue's and its PR's.
function pagesOf(repo: string, id: string, ref: ItemRef, pr?: number): string[] {
  return [...new Set([id, ...refNumbers(ref).map((n) => `${repo}#${n}`), ...(pr !== undefined ? [`${repo}#${pr}`] : [])])];
}

// Done already: a card that can't be closed doesn't fail it.
async function settled(repo: string, pages: string[], action: string, by: string): Promise<void> {
  try {
    await settleCards(getDb(), repo, pages, action, by);
  } catch (error) {
    log.error(`chat: no se pudieron cerrar las tarjetas de ${action} en ${repo}`, error);
  }
}

// The decision as the item's list names it; null for the ones that aren't in it.
export function listedAs(decision: unknown): DecideId | null {
  if (decision === 'merge') return 'merge';
  if (decision === 'close') return 'close-pr';
  if (decision === 'approve') return 'approve';
  if (decision === 'draft') return 'to-draft';
  if (decision === 'ready') return 'to-ready';

  return null;
}

// What a decision leaves on the page and in the sidebar before the integration answers (#1293).
function shownDecision(given: Record<string, unknown>, { prNumber, issueNumber }: { prNumber: number; issueNumber?: number }, by: string): Shown | null {
  const pr = (as: NonNullable<Shown['pr']>['as']) => ({ by, pr: { number: prNumber, as } });
  if (given.decision === 'merge') return pr('merged');
  if (given.decision === 'approve') return pr('approved');
  if (given.decision === 'draft' || given.decision === 'ready') return pr(given.decision);
  if (given.decision !== 'close') return null;

  return { ...pr('closed'), ...(given.closeIssue === true && issueNumber !== undefined ? { issue: { number: issueNumber, as: 'not_planned' as const } } : {}) };
}

// On a PR: approve, merge or close it, take it out of draft or back, ask for an adjustment, answer its questions, as the person (#195).
export async function decideFor(person: Person, id: string, given: Record<string, unknown>, wake?: Wake) {
  const [ctx, files] = await Promise.all([itemContext(person.access, id), filesContext(person.access, id)]);
  if (!ctx?.detail.pr || !files) throw new DomainError(NO_PR.error, { status: 404 });
  mayAct(person, ctx.entry.productRepo);

  // Approving, merging and closing are in the item's list (#1081): what it doesn't offer them isn't done.
  const asked = listedAs(given.decision);
  if (asked) await mustOffer(ctx, viewerOf(person), asked);

  const repo = ctx.entry.productRepo;
  const issueNumber = refIssue(ctx.ref);
  // Closing it with its issue: the reason also goes to whoever asked for
  // it in the portal, kept before GitHub hears of it (follow.ts).
  const reason = typeof given.text === 'string' ? given.text.trim() : '';
  const noted =
    given.decision === 'close' && given.closeIssue === true && reason
      ? await noteClosing(repo, { issue: issueNumber, pr: files.prNumber }, reason, person.session.login)
      : null;
  try {
    const pending = await knownPending(person.session, repo, files.prNumber);
    const pr = ctx.detail.pr;
    const target = { prNumber: files.prNumber, ...(issueNumber !== undefined ? { issueNumber } : {}), files: files.files, pr, pending };
    const done = await optimistically(repo, shownDecision(given, target, person.session.login), () =>
      runDecision(ctx.entry, target, person.session, given, config.githubLogin, wake),
    );
    // Its review, its comments, its state: all of it on the page and in the sidebar.
    expirePage(repo, ctx.ref, [files.prNumber]);
    // Without a pending review the decision left the person's own as it was: read again without making them wait.
    expirePersonFiles(person.session.login, repo, files.prNumber, { wait: pending !== null });
    if (given.decision === 'merge') mergedOnGithub(repo, [files.prNumber]);
    expireGithub(repo);
    if (asked) await settled(repo, pagesOf(repo, id, ctx.ref, files.prNumber), asked, person.session.login);
    return done;
  } catch (error) {
    // Refused: the page offered it from an old read of the PR, or it moved meanwhile.
    if (given.decision === 'merge') {
      expireItem(repo, [files.prNumber]);
      expireGithub(repo);
    }
    if (noted !== null) await dropCloseNote(noted).catch((e) => log.error(`tablero: no se pudo quitar el motivo del pedido P-${noted}`, e));
    throw error;
  }
}

// The verdicts of a review that the item's list offers (#1081).
const VERDICTS = new Map<unknown, DecideId>([
  ['APPROVE', 'approve'],
  ['REQUEST_CHANGES', 'request-changes'],
]);

// What the list doesn't offer them isn't sent. The review panel of Archivos
// also reviews a draft, and finishes a review begun on a spec: neither is in
// the list, and the integration's rules decide. Nor is approving one already
// approved, which another reviewer may still do with their comments.
async function mustOfferReview(person: Person, id: string, verdict: DecideId): Promise<void> {
  const ctx = await itemContext(person.access, id);
  const pr = ctx?.detail.pr;
  if (!ctx || !pr || (pr.state === 'OPEN' && (pr.isDraft || (verdict === 'approve' && isApproved(pr))))) return;

  await mustOffer(ctx, viewerOf(person), verdict);
}

// { action: comment | reply | resolve | viewed | pending-… | submit, … } on a PR's files, as the person.
export async function filesActionFor(person: Person, id: string, given: Record<string, unknown>, wake?: Wake) {
  const ctx = await filesContext(person.access, id);
  if (!ctx) throw new DomainError(NO_PR.error, { status: 404 });
  const repo = ctx.entry.productRepo;
  // Marking a file as looked at is only the person's own.
  if (given.action !== 'viewed') mayAct(person, repo);

  const verdict = given.action === 'submit' ? VERDICTS.get(given.event) : undefined;
  if (verdict) await mustOfferReview(person, id, verdict);

  const pending = await knownPending(person.session, repo, ctx.prNumber);
  const reviewed = verdict
    ? { by: person.session.login, pr: { number: ctx.prNumber, as: verdict === 'approve' ? 'approved' : 'changes-requested' } as const }
    : null;
  const done = await optimistically(repo, reviewed, () =>
    runFilesAction(ctx.entry, ctx.prNumber, ctx.files, person.session, given, config.githubLogin, pending, wake),
  );
  // Whatever it was, it may be in the person's own: a viewed mark, their pending review.
  expirePersonFiles(person.session.login, repo, ctx.prNumber);
  // A viewed mark and a pending review are only the person's; the rest changes what everyone reads.
  if (!(given.action === 'viewed' || given.review || String(given.action).startsWith('pending-'))) expireItem(repo, [ctx.prNumber]);
  // An approval or a request for changes is on the PR's chips.
  if (given.action === 'submit') expireGithub(repo);
  // Resolving a thread leaves no card (the chat does it at once): only a verdict settles one.
  if (verdict) await settled(repo, [...new Set([id, `${repo}#${ctx.prNumber}`])], verdict, person.session.login);

  return done;
}

// Where a comment goes when nobody says: the page's own, an issue's or a PR's.
export const commentOn = (on: unknown, ref: ItemRef): 'issue' | 'pr' => (on === 'issue' || on === 'pr' ? on : ref.kind === 'issue' ? 'issue' : 'pr');

// A comment on the item's issue or PR, as the person: the box under its
// conversation, and the chat's comment.post (#959).
export async function commentFor(person: Person, id: string, on: unknown, text: unknown) {
  const ctx = await itemContext(person.access, id);
  if (!ctx) throw new DomainError(NO_ITEM.error, { status: 404 });
  const repo = ctx.entry.productRepo;
  mayAct(person, repo);

  const done = await runComment(ctx.entry, ctx.detail, person.session, commentOn(on, ctx.ref), text);
  // In the conversation right away; the read that follows confirms it.
  addDetailComment(repo, done.number, done.comment);
  expireDetails(repo, done.number);

  return done;
}

// The actions that close an issue, which a portal request's person hears
// about with its reason; and the ones that change the sidebar's list.
const CLOSING = new Set(['close-issue', 'finish-work', 'discard-work']);
const CHANGES_LIST = new Set(['assign', 'close-issue', 'finish-work', 'discard-work', 'unblock', 'rerun-checks', 'pause-work', 'resume-work', 'cancel-run']);
const PENDING_ACTIONS = new Set(['assign', 'explore']);
// How each one leaves a GitHub issue, shown before GitHub answers (#1293).
const CLOSED_AS = new Map<string, 'completed' | 'not_planned'>([
  ['finish-work', 'completed'],
  ['discard-work', 'not_planned'],
  ['close-issue', 'not_planned'],
]);

export interface AskedAction {
  action: string;
  text?: unknown;
  app?: unknown;
  repo?: string;
  pr?: number;
  old?: number;
  base?: string;
  run?: AskedRun;
  fresh?: boolean;
  // How its page showed the issue it delegates (#1146): refused if it changed.
  seen?: SeenIssue;
}

type Ctx = NonNullable<Awaited<ReturnType<typeof itemContext>>>;

// What's done to an issue of another tracker that ronin doesn't have yet
// (#699), from its page: in the repo picked among its workspace's (the
// item's, otherwise), then started now. Only what its Acciones offer.
// Delegated with several and nothing saying which, it's refused: never the first one.
async function askPending(person: Person, ctx: Ctx, asked: AskedAction, wake: Wake | undefined) {
  const ref = ctx.ref as WorkItemRef & { pending: NonNullable<WorkItemRef['pending']> };
  const { repos } = ref.pending;
  const repo = pendingRepo(ref, asked, ctx.entry.productRepo);
  const entry = repos.includes(repo) ? (await visibleRepos(person.access)).find((r) => r.productRepo === repo) : undefined;
  if (!entry) throw new ActionError(`${repo} no es un repositorio de ese workspace.`);
  mayAct(person, repo);
  const action = (await actionsOf({ ...ctx, entry, ref }, viewerOf(person))).find((a) => a.id === asked.action);
  if (!action || action.opens || (asked.repo !== undefined && asked.repo !== ctx.entry.productRepo && !action.repos))
    throw new ActionError('Esa acción no está disponible para este ítem ahora.');
  const app = typeof asked.app === 'string' ? asked.app : '';
  if (action.apps && !action.apps.includes(app)) throw new ActionError(`Falta la aplicación: una de ${action.apps.join(', ')}.`);
  const given = typeof asked.text === 'string' ? asked.text.trim() : '';
  // The context of a delegation keeps its lines: it's what was agreed, as a list more often than not.
  const text = action.id === 'assign' ? given.slice(0, MAX_TEXT) : given.replace(/\s+/g, ' ').slice(0, 2000);
  // The branch it starts from (#1040), one the repo has.
  const [base, run] = action.id === 'assign' ? await Promise.all([checkBase(entry, asked.base), checkRun(repo, asked.run)]) : [];
  const done = await runPendingAction(entry, ref, person.session.login, action, {
    ...(app ? { app } : {}),
    ...(text ? { text } : {}),
    ...(base ? { base } : {}),
    ...(run ? { run } : {}),
  });
  if (!done.existing)
    await (wake ?? (async () => {}))(repo, [issueResource(branchIdOf(done.key))], action.id === 'assign' ? ['assign', 'issues'] : ['issue-commands']).catch(
      (error) => log.error(`tablero: no se pudo arrancar ${done.key} enseguida; lo toma el próximo tick`, error),
    );
  expireWorkDetails(ref.id);
  expireGithub(repo);
  return done;
}

// One of the item's actions, as the person; `wake` starts its run now.
export async function itemActionFor(person: Person, id: string, asked: AskedAction, wake?: Wake) {
  const { action, text, app, repo, pr, old, base, run, fresh } = asked;
  const ctx = await itemContext(person.access, id);
  if (!ctx) throw new DomainError(NO_ITEM.error, { status: 404 });
  const own = ctx.entry.productRepo;
  mayAct(person, own);

  if (action === 'refresh') return await refreshItem(ctx, wake);
  if (action === 'assign' && asked.seen) await mustBeAsSeen(own, ctx.ref, asked.seen);

  const actions = await actionsOf(ctx, viewerOf(person));
  // A pull request linked to the issue, replaced or unlinked (#945, #956): it moves to ronin's works, or its PR leaves the page.
  if (ctx.ref.kind === 'work' && (action === 'link-pr' || action === 'replace-pr' || action === 'unlink-pr')) {
    const done = await runLinkAction(ctx.entry, ctx.ref, ctx.gh, actions, person.session, action, { pr, old });
    expirePage(own, ctx.ref, [], { files: false });
    expireDetails(own);
    expireGithub(own);
    return done;
  }
  if (ctx.ref.kind === 'work' && ctx.ref.pending) return await askPending(person, ctx, { action, text, app, repo, base, run }, wake);
  // One the model has that nobody delegated: delegated, a spec or an exploration asked, the same way, in its repo.
  if (ctx.ref.kind === 'work' && PENDING_ACTIONS.has(action) && actions.some((a) => a.id === action)) {
    const pending = { workspace: ctx.ref.id.split('/')[0], repos: [own] };
    return await askPending(person, { ...ctx, ref: { ...ctx.ref, pending } }, { action, text, app, base, run }, wake);
  }
  // Closing a portal request's issue with a reason: the person gets it
  // too, as when its PR is closed from the tablero (the decision).
  const reason = typeof text === 'string' ? text.trim() : '';
  if (NOT_PLANNED.has(action) && !reason && actions.some((a) => a.id === action && a.text?.required))
    throw new DomainError(REASON_FOR_REQUEST, { status: 400 });
  const noted =
    CLOSING.has(action) && ctx.ref.kind !== 'pr' && reason
      ? await noteClosing(own, ctx.ref.kind === 'work' ? { work: ctx.ref.tracker.id } : { issue: ctx.ref.number }, reason, person.session.login)
      : null;
  try {
    const closedAs = CLOSED_AS.get(action);
    const closed = closedAs && ctx.ref.kind === 'issue' && actions.some((a) => a.id === action) ? { number: ctx.ref.number, as: closedAs } : null;
    const done = await optimistically(own, closed && { by: person.session.login, issue: closed }, () =>
      runAction(ctx.entry, ctx.ref, actions, person.session, { id: action, text, app, base, run, fresh }, { wake }),
    );
    // The next read shows the comment and whatever the action changed.
    expirePage(own, ctx.ref, [], { files: false });
    // Taken, it moves to ronin's issues; closed, it leaves the list; its checks, running again.
    if (CHANGES_LIST.has(action)) expireGithub(own);
    await settled(own, pagesOf(own, id, ctx.ref), action, person.session.login);
    return done;
  } catch (error) {
    if (noted !== null) await dropCloseNote(noted).catch((e) => log.error(`tablero: no se pudo quitar el motivo del pedido P-${noted}`, e));
    throw error;
  }
}

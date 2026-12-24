import { config } from '@platform/config/config.js';
import type { Access } from '@domains/access/types.js';
import { getDb, type Db } from '@platform/db/db.js';
import { listRequests } from '@domains/portal/requests.js';
import { requestBehind } from '@domains/portal/close-note.js';
import { roninIsPerson } from '@domains/workspaces/integrations.js';
import { isExplorationPr } from '@domains/explorations/review.js';
import { can } from '@domains/access/team.js';
import { runningOf } from '@platform/agents/runs.js';
import { log } from '@platform/logger.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { ActionError, askReasonForRequest, listActions } from '../actions.js';
import { refusalOf, type ActionPerson, type DecideId } from '../actions/decide.js';
import { REFRESH, specIssueOf } from '../actions/list.js';
import { lastSessionOf } from '@domains/spec/store.js';
import { refIssue, refNumbers } from '../detail.js';
import { personOf } from '../files.js';
import type { ActionView, ItemRef } from '../types.js';
import { repoAppPaths } from '@domains/runtime/manifest.js';
import { workOfChange } from '../works.js';
import type { MergeReadiness } from '@domains/develop/merge.js';
import { openWorkKey, touchViewing } from '@apps/api/jobs/watch/store.js';
import { itemContext } from './context.js';
import { readinessOf } from './merge.js';

// An item's page: what it is, what can be asked of it, and its portal request.

// What closing the item closes, to find the portal request behind it.
function closingRef(ref: ItemRef): { issue?: number; work?: string } {
  if (ref.kind === 'work') return { work: ref.tracker.id };

  return ref.kind === 'pr' ? {} : { issue: ref.number };
}

type ItemContext = NonNullable<Awaited<ReturnType<typeof itemContext>>>;

type ListedItem = Pick<ItemContext, 'entry' | 'ref' | 'gh' | 'detail'>;

// Who looks at the item or asks for something on it.
export interface Viewer {
  login: string;
  access: Access;
}

// What the list needs to know of them: their permission, and on a PR, their
// account in the integration. Unreadable, the list goes on without it, and
// running the action says what's wrong.
async function personIn({ entry, detail: { pr } }: ListedItem, viewer: Viewer): Promise<ActionPerson> {
  const allowed = can(viewer.access, entry.productRepo, 'acciones');
  if (!allowed || !pr) return { can: allowed, identity: null, ronin: null };

  try {
    const code = await codeOf(entry.productRepo);

    return { can: allowed, identity: await personOf(viewer.login, code), ronin: code.code.actor.identity };
  } catch (error) {
    log.error(`tablero: no se pudo leer la cuenta de ${viewer.login} para ${entry.productRepo}#${pr.number}`, error);

    return { can: allowed, identity: null, ronin: null };
  }
}

const isExploration = ({ detail: { pr } }: ListedItem) => isExplorationPr({ headRefName: pr?.headRefName ?? '' });

// The runs of its work going now (#1192). Unreadable, cancelling isn't offered.
async function runningIn({ entry, ref, gh }: ListedItem): Promise<string[]> {
  const work = gh?.issues.find((i) => (ref.kind === 'work' ? i.id === ref.id : ref.kind === 'issue' && i.number === ref.number));
  if (!work) return [];

  const of = {
    repo: entry.productRepo,
    ...(work.workId ? { workId: work.workId } : {}),
    ...(work.number !== undefined ? { issueNumber: work.number } : {}),
  };
  try {
    return (await runningOf(getDb(), of)).map((run) => run.runId);
  } catch (error) {
    log.error(`tablero: no se pudo ver qué corre en ${ref.kind === 'work' ? ref.id : `${entry.productRepo}#${ref.number}`}`, error);

    return [];
  }
}

async function listFor(ctx: ListedItem, person: ActionPerson, merge: MergeReadiness | null): Promise<ActionView[]> {
  const [apps, request, running] = await Promise.all([repoAppPaths(ctx.entry), requestBehind(ctx.entry.productRepo, closingRef(ctx.ref)), runningIn(ctx)]);
  const actions = listActions({ ref: ctx.ref, gh: ctx.gh, detail: ctx.detail, apps, person, exploration: isExploration(ctx), merge, running });

  return request ? askReasonForRequest(actions) : actions;
}

// The item's actions for that person, with the repo's apps and where each
// one lives. The only way to its list (#1081): the page shows this one, and
// what runs an action looks for it here again.
export async function actionsOf(ctx: ListedItem, viewer: Viewer): Promise<ActionView[]> {
  const [person, merge] = await Promise.all([personIn(ctx, viewer), readinessOf(ctx)]);

  const listed = await listFor(ctx, person, merge);

  return person.can ? [...listed, REFRESH] : listed;
}

const DECIDED = new Set<string>([
  'approve',
  'approve-spec',
  'request-changes',
  'merge',
  'close-pr',
  'to-draft',
  'to-ready',
  'edit-pr',
  'resolve-thread',
  'reply-comment',
]);
const NOT_OFFERED = 'Esa acción no está disponible para este ítem ahora.';

// The list, and why one isn't in it: what the chat says when ronin asks for
// one the page doesn't offer (#1081).
export async function offeredTo(ctx: ListedItem, viewer: Viewer): Promise<{ actions: ActionView[]; why: (id: string) => string }> {
  const [person, merge] = await Promise.all([personIn(ctx, viewer), readinessOf(ctx)]);
  const actions = await listFor(ctx, person, merge);
  const pr = ctx.detail.pr;
  const why = (id: string) => (DECIDED.has(id) && pr && refusalOf(id as DecideId, pr, person, isExploration(ctx), merge)) || NOT_OFFERED;

  return { actions, why };
}

// Whether it's ready is what running the merge reads again (mergeAsPerson),
// not what the page had: here, only the rest of its rules.
const READ_WHEN_RUN: MergeReadiness = { ready: true, why: null };

// Before running what's decided on the item's PR: a 409 with the reason
// when its list doesn't offer it to them.
export async function mustOffer(ctx: ListedItem, viewer: Viewer, id: DecideId): Promise<void> {
  const person = await personIn(ctx, viewer);
  const actions = await listFor(ctx, person, READ_WHEN_RUN);
  if (actions.some((a) => a.id === id)) return;

  const why = ctx.detail.pr && refusalOf(id, ctx.detail.pr, person, isExploration(ctx), READ_WHEN_RUN);
  throw new ActionError(why || NOT_OFFERED);
}

export async function detail(access: Access, id: string, login: string) {
  const ctx = await itemContext(access, id);
  if (!ctx) return null;
  // `ronin`: its login, so the page can tell its comments apart, and
  // `roninBot`, whether they get «bot»: not when the account is a person's
  // own, who writes from it too. `exploration`:
  // an exploration PR, whose page has its findings to review (#93).
  const ref = ctx.ref;
  const repo = ctx.entry.productRepo;
  // A work of Linear or JIRA: its comments are asked for while it's open.
  const work =
    ref.kind === 'work' && !ref.pending ? [openWorkKey({ connectionId: ref.tracker.connectionId, externalId: ref.tracker.id, repo, item: ref.id })] : [];
  touchViewing(getDb(), [...refNumbers(ref).map((n) => `${repo}#${n}`), ...work]);
  const pr = ref.kind === 'pr' ? ctx.gh?.prs.find((p) => p.number === ref.number) : undefined;
  return {
    ref: ctx.ref,
    // Its repo, from the model: a tracker's issue opened by its id doesn't say it.
    repo: ctx.entry.productRepo,
    ronin: config.githubLogin,
    roninBot: !(await roninIsPerson(getDb(), config.githubLogin)),
    ...ctx.detail,
    exploration: Boolean(pr && isExplorationPr(pr)),
    linked: linkedOf(ctx),
    // Each one with where the page draws it: the head, the menu or a thread (#1081).
    actions: await actionsOf(ctx, { login, access }),
    pedido: await requestOf(ctx.entry.productRepo, ctx.ref),
    spec: await specOf(getDb(), ctx.entry.productRepo, ctx.ref),
  };
}

// Its spec (#1086), going on or ended: the page opens on its draft, also once
// it's approved and the issue is an epic. Null for one that never had one.
// `local`: in the workspace's specs git (#1141), without a pull request.
export async function specOf(db: Db, repo: string, ref: ItemRef): Promise<{ id: string; status: string; outcome: string | null; local: boolean } | null> {
  const issue = specIssueOf(ref);
  if (issue === null) return null;

  const session = await lastSessionOf(db, repo, issue);

  return session ? { id: session.id, status: session.status, outcome: session.outcome ?? null, local: session.specRepo !== null } : null;
}

// A work's pull requests linked by hand (#945, #956), each with what
// GitHub's read of the open ones says: its page has a tab for each.
function linkedOf(ctx: ItemContext) {
  const ref = ctx.ref;
  const work = ref.kind === 'work' ? ctx.gh?.issues.find((w) => w.id === ref.id) : undefined;

  return (work?.linked ?? []).map((p) => {
    const read = ctx.gh?.prs.find((o) => o.number === p.number);
    return { ...p, ...(read ? { title: read.title, author: read.author, branch: read.headRefName, draft: read.isDraft } : {}) };
  });
}

// The portal request an issue or PR came from (#132), to link its page.
// With another tracker (#501), its work: the work itself, or the one a PR
// of it (any of its slices) belongs to in the model.
async function requestOf(repo: string, ref: ItemRef) {
  const issue = refIssue(ref);
  const pr = ref.kind === 'pr' ? ref.number : ref.pr;
  const requests = (await listRequests()).filter((r) => r.repo === repo);
  const db = getDb();
  const prWork = pr !== undefined && requests.some((r) => r.work) ? await workOfChange(db, repo, pr) : null;
  const request = requests.find(
    (r) =>
      (issue !== undefined && r.issue?.number === issue) ||
      (pr !== undefined && r.pr === pr) ||
      (ref.kind === 'work' && r.work?.key === ref.key) ||
      (prWork !== null && r.work?.id === prWork),
  );

  return request ? { number: request.number, title: request.title } : null;
}

import { config } from '@platform/config/config.js';
import type { Access } from '@domains/access/types.js';
import { getDb } from '@platform/db/db.js';
import { listRequests } from '@domains/portal/requests.js';
import { requestBehind } from '@domains/portal/close-note.js';
import { isExplorationPr } from '@domains/explorations/review.js';
import { askReasonForRequest, listActions } from '../actions.js';
import { refIssue } from '../detail.js';
import type { ActionView, ItemRef } from '../types.js';
import { repoAppPaths } from '@domains/runtime/manifest.js';
import { workOfChange } from '../works.js';
import { itemContext } from './context.js';

// An item's page: what it is, what can be asked of it, and its portal request.

// What closing the item closes, to find the portal request behind it.
function closingRef(ref: ItemRef): { issue?: number; work?: string } {
  if (ref.kind === 'work') return { work: ref.tracker.id };

  return ref.kind === 'pr' ? {} : { issue: ref.number };
}

type ItemContext = NonNullable<Awaited<ReturnType<typeof itemContext>>>;

// The item's actions, with the repo's apps and where each one lives. The
// only way to its list (#1081): the page shows this one, and what runs an
// action looks for it here again.
export async function actionsOf(ctx: Pick<ItemContext, 'entry' | 'ref' | 'gh' | 'detail'>): Promise<ActionView[]> {
  const [apps, request] = await Promise.all([repoAppPaths(ctx.entry), requestBehind(ctx.entry.productRepo, closingRef(ctx.ref))]);
  const actions = listActions({ ref: ctx.ref, gh: ctx.gh, detail: ctx.detail, apps });

  return request ? askReasonForRequest(actions) : actions;
}

export async function detail(access: Access, id: string) {
  const ctx = await itemContext(access, id);
  if (!ctx) return null;
  // `ronin`: its login, so the page can tell its comments apart. `exploration`:
  // an exploration PR, whose page has its findings to review (#93).
  const ref = ctx.ref;
  const pr = ref.kind === 'pr' ? ctx.gh?.prs.find((p) => p.number === ref.number) : undefined;
  return {
    ref: ctx.ref,
    ronin: config.githubLogin,
    ...ctx.detail,
    exploration: Boolean(pr && isExplorationPr(pr)),
    linked: linkedOf(ctx),
    actions: await actionsOf(ctx),
    pedido: await requestOf(ctx.entry.productRepo, ctx.ref),
  };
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

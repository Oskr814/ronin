import type { Db } from '@platform/db/db.js';
import { isTrackerKey, isWorkspaceItem } from '@platform/actions/catalog/chat.js';
import { can } from '@domains/access/team.js';
import { visibleRepos } from '@domains/access/visible.js';
import { moveChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import { itemRef, type itemContext } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { ItemDetail, ItemRef } from '@apps/api/dashboard/items/types.js';
import { workspaceActionsOf, workspaceIdOf } from '../workspace.js';

// Delegar a ronin from the workspace's chat: `work.delegate` names an issue
// that exists, by its tracker's key (PROJ-12) or as owner/repo#27, found as
// read.item finds it, with the access of who wrote the message. The row is
// aimed at that issue, and from there it's the item's own: its list for that
// person, its card, its confirmation and its button (check.ts, execute.ts).
// An item's chat delegates its page's issue, and no other.
//
// An issue of Jira or Linear that ronin doesn't have yet has no repo of its
// own: with several in its workspace, `repo` says which, and without it it's
// refused, for ronin to pick it from the conversation or ask. Never the first one.

export const NO_ITEM = 'Falta el issue que se delega: su clave (PROJ-12) o dueño/nombre#27.';

export const NOT_SEEN = 'Ese issue no existe, o no está entre lo que ves en el tablero.';

export const ONLY_THIS = 'Desde aquí se delega el issue de esta página. Otro se delega desde el chat del workspace.';

export const whichRepo = (item: string, repos: string[]) => `Falta en qué repositorio se trabaja ${item}. Puede ser ${repos.join(', ')}.`;

export const notItsRepo = (repo: string, repos: string[]) => `${repo} no es un repositorio donde se pueda delegar ese issue. Puede ser ${repos.join(', ')}.`;

const NOT_OFFERED = 'Aquí no se ofrece eso.';

const GITHUB_REF = /^[\w.-]+\/[\w.-]+#\d+$/;

// The workspaces whose issues are Jira's or Linear's, among the ones whose
// repos the person sees: the conversation's first.
async function trackerSlugs(db: Db, workspace: string, person: Person): Promise<string[]> {
  const seen = new Set((await visibleRepos(person.access)).map((r) => r.productRepo));
  const rows = await db
    .selectFrom('workspaces')
    .innerJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .innerJoin('projects', 'projects.workspace_id', 'workspaces.id')
    .select(['workspaces.id', 'workspaces.slug', 'projects.repo'])
    .where('connections.integration', '!=', 'github')
    .where('connections.disabled_at', 'is', null)
    .orderBy('workspaces.id')
    .execute();
  const ours = rows.filter((r) => seen.has(r.repo)).sort((a, b) => Number(b.id === workspace) - Number(a.id === workspace));

  return [...new Set(ours.map((r) => r.slug))];
}

interface Target {
  item: string;
  repo: string;
  // The repos it can be delegated in, when ronin doesn't have it yet.
  pending?: string[];
}

const targetOf = (item: string, ctx: { entry: { productRepo: string }; ref: ItemRef }): Target => ({
  item,
  repo: ctx.entry.productRepo,
  ...(ctx.ref.kind === 'work' && ctx.ref.pending ? { pending: ctx.ref.pending.repos } : {}),
});

// The issue's dashboard id and its repo, or null when the person doesn't see it.
async function found(db: Db, workspace: string, given: string, person: Person): Promise<Target | null> {
  const ids = GITHUB_REF.test(given)
    ? [given]
    : isTrackerKey(given)
      ? (await trackerSlugs(db, workspace, person)).map((slug) => `${slug}/${given.toUpperCase()}`)
      : [];
  for (const id of ids) {
    const ctx = await itemRef(person.access, id);
    if (ctx) return targetOf(id, ctx);
  }

  return null;
}

// Whether what an item's chat names is its own page's issue.
function isOwn(row: Pick<ChatAction, 'item' | 'repo'>, given: string): boolean {
  const id = given.startsWith('#') ? `${row.repo}${given}` : given;
  const item = row.item.toLowerCase();

  return id.toLowerCase() === item || (isTrackerKey(given) && item.endsWith(`/${given.toLowerCase()}`));
}

// The repo it's worked in: the one named, or the only one there is.
function repoOf(target: Target, named: unknown, person: Person): { repo: string } | { why: string } {
  const all = target.pending ?? [target.repo];
  if (typeof named === 'string') return all.includes(named) ? { repo: named } : { why: notItsRepo(named, all) };

  const own = all.filter((repo) => can(person.access, repo, 'acciones'));
  if (own.length > 1) return { why: whichRepo(target.item.split('/').pop()!, own) };

  return { repo: own[0] ?? target.repo };
}

const givenOf = (row: ChatAction) => (typeof row.input.item === 'string' ? row.input.item.trim() : '');

// The row aimed at the issue it delegates, or why not. Null when it isn't
// there to take any more. What isn't `work.delegate` goes on as it is.
export async function aimDelegate(db: Db, row: ChatAction, person: Person): Promise<{ row: ChatAction } | { why: string } | null> {
  if (row.action !== 'assign') return { row };

  const given = givenOf(row);
  if (!isWorkspaceItem(row.item)) {
    if (given && !isOwn(row, given)) return { why: ONLY_THIS };
    // A GitHub issue is in its own repo: there's nothing to read.
    if (GITHUB_REF.test(row.item)) return aimAt(db, row, { item: row.item, repo: row.repo }, person);
    const ctx = await itemRef(person.access, row.item);

    // Gone: its check says so.
    return ctx ? aimAt(db, row, targetOf(row.item, ctx), person) : { row };
  }
  if (!given) return { why: NO_ITEM };

  const workspace = workspaceIdOf(row.item);
  if (!(await workspaceActionsOf(db, workspace, person.access)).some((a) => a.id === 'assign')) return { why: NOT_OFFERED };

  const target = await found(db, workspace, given, person);
  if (!target) return { why: NOT_SEEN };

  // `from` keeps where it was asked, for its card and its retries: the agent can't pass it (the schema is strict).
  return aimAt(db, row, target, person, { from: FROM_WORKSPACE });
}

// `repo` stays in what it's asked with only when there was one to pick: the page's button takes it then.
async function aimAt(
  db: Db,
  row: ChatAction,
  target: Target,
  person: Person,
  more: Record<string, unknown> = {},
): Promise<{ row: ChatAction } | { why: string } | null> {
  const picked = repoOf(target, row.input.repo, person);
  if ('why' in picked) return picked;

  const { repo: _, ...asked } = row.input;
  const input = { ...asked, ...more, ...(target.pending ? { repo: picked.repo } : {}) };
  const aimed = await moveChatAction(db, row.id, ['asking'], 'asking', { item: target.item, repo: picked.repo, input });

  return aimed && { row: aimed };
}

type ItemContext = NonNullable<Awaited<ReturnType<typeof itemContext>>>;

// The row in its page's repo. An issue of another tracker that ronin doesn't
// have yet has its page in one of its workspace's, which changes when its
// project gets known, and its conversation keeps the one it was opened with.
// Delegar says its own (aimDelegate). Null when it isn't there to take any more.
export async function aimPage(db: Db, row: ChatAction, person: Person): Promise<ChatAction | null> {
  if (row.action === 'assign' || isWorkspaceItem(row.item) || GITHUB_REF.test(row.item)) return row;

  const ctx = await itemRef(person.access, row.item);
  const own = ctx?.entry.productRepo;
  if (!own || own === row.repo || ctx.ref.kind !== 'work' || !ctx.ref.pending?.repos.includes(row.repo)) return row;

  return moveChatAction(db, row.id, ['asking'], 'asking', { repo: own });
}

// The issue in the repo it's delegated in, which may not be its page's
// while ronin doesn't have it. Null when it's not one of its.
export async function inItsRepo(ctx: ItemContext, row: ChatAction, person: Person): Promise<ItemContext | null> {
  if (ctx.entry.productRepo === row.repo) return ctx;
  if (row.action !== 'assign' || ctx.ref.kind !== 'work' || !ctx.ref.pending?.repos.includes(row.repo)) return null;
  const entry = (await visibleRepos(person.access)).find((r) => r.productRepo === row.repo);

  return entry ? { ...ctx, entry } : null;
}

const FROM_WORKSPACE = 'workspace';

// What the card names when the workspace's chat asked: the issue's title, linking to its page.
export function delegatedItem(row: ChatAction, detail: Pick<ItemDetail, 'issue' | 'work'>): { id: string; title: string } | undefined {
  if (row.action !== 'assign' || row.input.from !== FROM_WORKSPACE) return undefined;

  return { id: row.item, title: detail.issue?.title ?? detail.work?.title ?? row.item };
}

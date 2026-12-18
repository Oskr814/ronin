import type { Db } from '@platform/db/db.js';
import { isTrackerKey, isWorkspaceItem } from '@platform/actions/catalog/chat.js';
import { visibleRepos } from '@domains/access/visible.js';
import { moveChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import { itemRef } from '@apps/api/dashboard/items/service.js';
import type { Person } from '@apps/api/dashboard/items/service/acts.js';
import type { ItemDetail } from '@apps/api/dashboard/items/types.js';
import { workspaceActionsOf, workspaceIdOf } from '../workspace.js';

// Delegar a ronin from the workspace's chat: `work.delegate` names an issue
// that exists, by its tracker's key (PROJ-12) or as owner/repo#27, found as
// read.item finds it, with the access of who wrote the message. The row is
// aimed at that issue, and from there it's the item's own: its list for that
// person, its card, its confirmation and its button (check.ts, execute.ts).
// An item's chat delegates its page's issue, and no other.

export const NO_ITEM = 'Falta el issue que se delega: su clave (PROJ-12) o dueño/nombre#27.';

export const NOT_SEEN = 'Ese issue no existe, o no está entre lo que ves en ronin.';

export const ONLY_THIS = 'Desde aquí se delega el issue de esta página. Otro se delega desde el chat del workspace.';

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

// The issue's dashboard id and its repo, or null when the person doesn't see it.
async function found(db: Db, workspace: string, given: string, person: Person): Promise<{ item: string; repo: string } | null> {
  const ids = GITHUB_REF.test(given)
    ? [given]
    : isTrackerKey(given)
      ? (await trackerSlugs(db, workspace, person)).map((slug) => `${slug}/${given.toUpperCase()}`)
      : [];
  for (const id of ids) {
    const ctx = await itemRef(person.access, id);
    if (ctx) return { item: id, repo: ctx.entry.productRepo };
  }

  return null;
}

// Whether what an item's chat names is its own page's issue.
function isOwn(row: Pick<ChatAction, 'item' | 'repo'>, given: string): boolean {
  const id = given.startsWith('#') ? `${row.repo}${given}` : given;
  const item = row.item.toLowerCase();

  return id.toLowerCase() === item || (isTrackerKey(given) && item.endsWith(`/${given.toLowerCase()}`));
}

const givenOf = (row: ChatAction) => (typeof row.input.item === 'string' ? row.input.item.trim() : '');

// The row aimed at the issue it delegates, or why not. Null when it isn't
// there to take any more. What isn't `work.delegate` goes on as it is.
export async function aimDelegate(db: Db, row: ChatAction, person: Person): Promise<{ row: ChatAction } | { why: string } | null> {
  if (row.action !== 'assign') return { row };

  const given = givenOf(row);
  if (!isWorkspaceItem(row.item)) return !given || isOwn(row, given) ? { row } : { why: ONLY_THIS };
  if (!given) return { why: NO_ITEM };

  const workspace = workspaceIdOf(row.item);
  if (!(await workspaceActionsOf(db, workspace, person.access)).some((a) => a.id === 'assign')) return { why: NOT_OFFERED };

  const target = await found(db, workspace, given, person);
  if (!target) return { why: NOT_SEEN };

  // `from` keeps where it was asked, for its card and its retries: the agent can't pass it (the schema is strict).
  const aimed = await moveChatAction(db, row.id, ['asking'], 'asking', { ...target, input: { ...row.input, from: FROM_WORKSPACE } });

  return aimed && { row: aimed };
}

const FROM_WORKSPACE = 'workspace';

// What the card names when the workspace's chat asked: the issue's title, linking to its page.
export function delegatedItem(row: ChatAction, detail: Pick<ItemDetail, 'issue' | 'work'>): { id: string; title: string } | undefined {
  if (row.action !== 'assign' || row.input.from !== FROM_WORKSPACE) return undefined;

  return { id: row.item, title: detail.issue?.title ?? detail.work?.title ?? row.item };
}

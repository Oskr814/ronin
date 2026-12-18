import { WORKSPACE_ITEM, type WorkspaceActionId } from '@platform/actions/catalog/chat.js';
import type { Db } from '@platform/db/db.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { can } from '@domains/access/team.js';
import { visibleRepos } from '@domains/access/visible.js';
import type { Access } from '@domains/access/types.js';
import type { ChatOffer } from '@domains/chat/types.js';

// The workspace's list (#1083): what Hoy's page offers who writes in the
// workspace's chat, as an item's page has its own (actionsOf). Nuevo issue,
// in the workspace's repos where they have `acciones`, reading what needs
// someone, in the ones they see, and delegating an issue that exists where
// they have `acciones`. The chat asks only for these.

export interface WorkspaceActionView {
  id: WorkspaceActionId;
  label: string;
  // Where Nuevo issue creates: the workspace's repos where they may.
  repos?: string[];
}

export const workspaceItem = (workspaceId: string) => `${WORKSPACE_ITEM}${workspaceId}`;

export const workspaceIdOf = (item: string) => item.slice(WORKSPACE_ITEM.length);

// The workspace's repos that `access` sees, in ronin's order.
export async function workspaceRepos(db: Db, workspaceId: string, access: Access): Promise<RepoEntry[]> {
  const rows = await db.selectFrom('projects').select('repo').where('workspace_id', '=', workspaceId).execute();
  const ours = new Set(rows.map((r) => r.repo));

  return (await visibleRepos(access)).filter((entry) => ours.has(entry.productRepo));
}

export async function workspaceActionsOf(db: Db, workspaceId: string, access: Access): Promise<WorkspaceActionView[]> {
  const repos = await workspaceRepos(db, workspaceId, access);
  const creates = repos.filter((entry) => can(access, entry.productRepo, 'acciones')).map((entry) => entry.productRepo);

  return [
    ...(creates.length ? [{ id: 'new-issue' as const, label: 'Nuevo issue', repos: creates }] : []),
    ...(repos.length ? [{ id: 'attention' as const, label: 'Necesitan tu atención' }] : []),
    // An issue that exists, as its page delegates it: its own list says if it can (chat/actions/delegate.ts).
    ...(creates.length ? [{ id: 'assign' as const, label: 'Delegar a ronin' }] : []),
  ];
}

// What the session may ask for in the turn that answers the message.
export async function workspaceOffered(db: Db, workspaceId: string, access: Access): Promise<ChatOffer[]> {
  const item = workspaceItem(workspaceId);

  return (await workspaceActionsOf(db, workspaceId, access)).map((action) => ({ action: action.id, item }));
}

import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';

// How many previews are up at once (#898, part 4): at most
// previewMaxPerWorkspace in a workspace and appsMaxUp in all, the budget
// of apps of the installation (domains/runtime/budget.ts), which they come
// first in. A new one never waits nor is refused for it: the oldest up in
// the way is paused (room.ts), its data kept, for /preview to bring back.

export interface UpPreview {
  repo: string;
  pr: number;
  // Its repo's workspace, or the repo itself when it has none.
  workspace: string;
  startedAt: string;
}

// The previews up across every repo, oldest first.
export async function previewsUp(): Promise<UpPreview[]> {
  const rows = await getDb()
    .selectFrom('pr_previews')
    .leftJoin('projects', 'projects.repo', 'pr_previews.repo')
    .select(['pr_previews.repo', 'pr_previews.pr', 'pr_previews.state', 'projects.workspace_id'])
    .where('pr_previews.status', '=', 'up')
    .orderBy('projects.id')
    .execute();

  // A repo in two workspaces counts in the first.
  const seen = new Set<string>();
  return rows
    .filter((r) => !seen.has(`${r.repo}#${r.pr}`) && Boolean(seen.add(`${r.repo}#${r.pr}`)))
    .map((r) => ({
      repo: r.repo,
      pr: r.pr,
      workspace: r.workspace_id === null ? `repo:${r.repo}` : String(r.workspace_id),
      startedAt: (r.state as { startedAt?: string }).startedAt ?? '',
    }))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export async function workspaceOfRepo(repo: string): Promise<string> {
  const row = await getDb().selectFrom('projects').select('workspace_id').where('repo', '=', repo).orderBy('id').executeTakeFirst();

  return row ? String(row.workspace_id) : `repo:${repo}`;
}

// The previews to pause, oldest first, for `me` to be up within the limits:
// the ones in its workspace while it's over its limit, then any while the
// installation is. `me` itself never counts (it's coming up again).
export function inTheWay(
  up: UpPreview[],
  me: { repo: string; pr: number; workspace: string },
  limits = { workspace: config.previewMaxPerWorkspace, all: config.appsMaxUp },
): UpPreview[] {
  const others = up.filter((p) => !(p.repo === me.repo && p.pr === me.pr));
  const pause: UpPreview[] = [];
  const left = () => others.filter((p) => !pause.includes(p));
  while (left().filter((p) => p.workspace === me.workspace).length >= limits.workspace) pause.push(left().find((p) => p.workspace === me.workspace)!);
  while (left().length >= limits.all) pause.push(left()[0]);

  return pause;
}

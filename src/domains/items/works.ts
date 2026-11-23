import type { Db } from '@platform/db/db.js';
import type { Slice } from '@platform/integrations/github/checklist.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { REFLECTED_BLOCK_REASONS } from '@domains/model/keys.js';

// ronin's works of a repo, for the dashboard (#501, plan B's B5): from the
// model, not from the tracker's labels and checklist. A work's state, its
// block and its tasks are the model's; the tracker only reflects them.

// A work as the sidebar lists it. `id` is the dashboard's: the key itself in
// GitHub Issues (owner/repo#552, so its URL and its runs stay as they were),
// the workspace and the key in any other tracker (`<workspace>/ENG-12`, as
// two workspaces can each have an ENG-12). `number` only when it's an issue
// of the repo itself, the one its runs and PRs name.
export interface IssueView {
  id: string;
  key: string;
  number?: number;
  title: string;
  url: string;
  // As the tracker shows it: in progress while ronin is on it or its PR is
  // in review, blocked while a person has to act; 'other' while it waits
  // to be taken.
  status: 'in-progress' | 'blocked' | 'other';
  slices: Slice[];
  // Its issue in the tracker, to read it and write to it by the contract.
  tracker?: ExternalRef;
  // Its id in the model: what its runs record (#501, B6b).
  workId?: string;
  // In the model and nobody delegated it yet: the team's, like a portal
  // request's big one. Its page offers to delegate it.
  undelegated?: true;
}

const GITHUB_KEY = /^([^/\s#]+\/[^/\s#]+)#(\d+)$/;

export function workItemId(key: string, workspace: string): string {
  return GITHUB_KEY.test(key) ? key : `${workspace}/${key}`;
}

// The PR number of a change's key, when it's a PR of `repo`.
function prNumberIn(repo: string, key: string | null): number | null {
  const match = key ? GITHUB_KEY.exec(key) : null;
  return match && match[1].toLowerCase() === repo.toLowerCase() ? Number(match[2]) : null;
}

// The repo's open works (not done nor discarded), the newest first.
export async function modelWorks(db: Db, repo: string): Promise<IssueView[]> {
  const works = await db
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('workspaces', 'workspaces.id', 'works.workspace_id')
    .select(['works.id', 'works.key', 'works.title', 'works.state', 'workspaces.slug', 'workspaces.issues_connection_id'])
    .where('projects.repo', '=', repo)
    .where('works.state', 'not in', ['done', 'discarded'])
    .orderBy('works.created_at', 'desc')
    .execute();
  if (!works.length) return [];
  const ids = works.map((w) => w.id);

  const [refs, blocks, tasks] = await Promise.all([
    db
      .selectFrom('external_refs')
      .select(['entity_id', 'connection_id', 'external_id', 'url'])
      .where('entity_type', '=', 'work')
      .where('kind', '=', 'work')
      .where('entity_id', 'in', ids)
      .execute(),
    db
      .selectFrom('blocks')
      .select('entity_id')
      .where('entity_type', '=', 'work')
      .where('entity_id', 'in', ids)
      .where('reason', 'in', REFLECTED_BLOCK_REASONS)
      .where('resolved_at', 'is', null)
      .execute(),
    db
      .selectFrom('tasks')
      .leftJoin('external_refs as ref', (join) =>
        join.onRef('ref.entity_id', '=', 'tasks.change_id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
      )
      .select(['tasks.work_id', 'tasks.position', 'tasks.title', 'tasks.state', 'ref.external_id'])
      .where('tasks.work_id', 'in', ids)
      .orderBy('tasks.position')
      .execute(),
  ]);
  const blocked = new Set(blocks.map((b) => b.entity_id));

  return works.flatMap((work) => {
    const own = refs.filter((r) => r.entity_id === work.id);
    // Its issue in the workspace's tracker; before B1 filled the key, the
    // one whose id is it.
    const ref = own.find((r) => r.connection_id === work.issues_connection_id) ?? own.find((r) => r.external_id === work.key) ?? own[0];
    const key = work.key ?? ref?.external_id;
    if (!key) return [];
    const github = GITHUB_KEY.exec(key);
    const number = github && github[1].toLowerCase() === repo.toLowerCase() ? Number(github[2]) : undefined;
    const slices = tasks
      .filter((t) => t.work_id === work.id)
      // A slice counts from 0; a task's position, from 1.
      .map((t) => ({ index: t.position - 1, title: t.title, checked: t.state === 'merged', prNumber: prNumberIn(repo, t.external_id) }));

    return [
      {
        id: workItemId(key, work.slug),
        key,
        workId: work.id,
        ...(number !== undefined ? { number } : {}),
        title: work.title,
        url: ref?.url ?? '',
        status: blocked.has(work.id) ? 'blocked' : work.state === 'in_progress' || work.state === 'in_review' ? 'in-progress' : 'other',
        slices,
        ...(work.state === 'new' ? { undelegated: true as const } : {}),
        ...(ref ? { tracker: { connectionId: ref.connection_id, kind: 'work', id: ref.external_id, ...(ref.url ? { url: ref.url } : {}) } } : {}),
      },
    ];
  });
}

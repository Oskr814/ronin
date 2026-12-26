import type { Db } from '@platform/db/db.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { isShownPart } from '@domains/model/resume.js';
import { GITHUB_KEY, REFLECTED_BLOCK_REASONS, refKey, workItemId } from '@domains/model/keys.js';
import type { WorkPause } from '@domains/model/types.js';
import { stagedPhaseOfRow } from '@domains/model/staged.js';
import { assignmentOf } from '@domains/model/responsible.js';
import { INTEGRATION_NAMES } from '@platform/integrations/registry/vocabulary.js';
import { waitsOfWorks } from '@domains/model/groups/store.js';
import type { IssueView, SliceIssue, UnassignedView } from './types.js';

// ronin's works of a repo, for the dashboard (#501, plan B's B5): from the
// model, not from the tracker's labels and checklist. A work's state, its
// block and its tasks are the model's; the tracker only reflects them.

// The PR number of a change's key, when it's a PR of `repo`.
function prNumberIn(repo: string, key: string | null): number | null {
  const match = key ? GITHUB_KEY.exec(key) : null;
  return match && match[1].toLowerCase() === repo.toLowerCase() ? Number(match[2]) : null;
}

type LinkedView = NonNullable<IssueView['linked']>[number];

function linkedView(repo: string, key: string, url: string | null, state: LinkedView['state'], replacement?: unknown): LinkedView[] {
  const number = prNumberIn(repo, key);
  if (number === null) return [];

  return [{ number, url: url ?? '', state, ...(typeof replacement === 'number' ? { replacedBy: replacement } : {}) }];
}

// A slice's issue in the tracker (#1002), by the id its page opens with:
// GitHub's by its key (owner/repo#122), another tracker's after its workspace.
function sliceIssue(workspace: string, connectionId: string, id: string, url: string | null, key: string | null): SliceIssue {
  const shown = key ?? id;

  return { id: workItemId(shown, workspace), key: shown, url: url ?? '', tracker: { connectionId, kind: 'work', id, ...(url ? { url } : {}) } };
}

interface AssignedRow {
  options: unknown;
  integration: string | null;
  responsible_name: string | null;
  responsible_login: string | null;
}

function unassignedOf(work: AssignedRow): { unassigned?: UnassignedView } {
  const assignment = assignmentOf(work.options);
  if (assignment?.state !== 'unknown' && assignment?.state !== 'rejected') return {};

  return {
    unassigned: {
      tracker: INTEGRATION_NAMES[work.integration ?? ''] ?? 'el tracker',
      reason: assignment.state,
      ...(work.responsible_name ? { responsible: { login: work.responsible_login, name: work.responsible_name } } : {}),
      ...(assignment.who?.login ? { who: assignment.who.login } : {}),
    },
  };
}

// The repo's open works (not done nor discarded), the newest first.
export async function modelWorks(db: Db, repo: string): Promise<IssueView[]> {
  const works = await db
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('workspaces', 'workspaces.id', 'works.workspace_id')
    .leftJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .leftJoin('users', 'users.id', 'works.responsible_user_id')
    .select([
      'works.id',
      'works.key',
      'works.title',
      'works.state',
      'works.options',
      'works.agent_connection_id',
      'workspaces.slug',
      'workspaces.issues_connection_id',
    ])
    .select(['connections.integration', 'users.name as responsible_name', 'users.login as responsible_login'])
    .where('projects.repo', '=', repo)
    .where('works.state', 'not in', ['done', 'discarded'])
    .orderBy('works.created_at', 'desc')
    .execute();
  if (!works.length) return [];
  const ids = works.map((w) => w.id);

  const [waits, refs, blocks, tasks, loose, ended] = await Promise.all([
    waitsOfWorks(db, repo),
    db
      .selectFrom('external_refs')
      .select(['entity_id', 'connection_id', 'external_id', 'url'])
      .where('entity_type', '=', 'work')
      .where('kind', '=', 'work')
      .where('entity_id', 'in', ids)
      .execute(),
    db
      .selectFrom('blocks')
      .select(['entity_id', 'detail', 'created_at'])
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
      .leftJoin('changes', 'changes.id', 'tasks.change_id')
      // Its child work in the tracker, with its detail (#1002): a slice's issue.
      .leftJoin('external_refs as child', (join) =>
        join.onRef('child.entity_id', '=', 'tasks.id').on('child.entity_type', '=', 'task').on('child.kind', '=', 'work'),
      )
      // What its run left for ronin to publish (#1220): reviewed yet or not.
      .leftJoin('staged_changes as staged', 'staged.task_id', 'tasks.id')
      .select([
        'staged.sha as staged_sha',
        'staged.title as staged_title',
        'staged.reviewed_sha as staged_reviewed_sha',
        'staged.review_failed as staged_review_failed',
        'staged.presentation as staged_presentation',
        'staged.pr_number as staged_pr',
        'tasks.work_id',
        'tasks.position',
        'tasks.title',
        'tasks.state',
        'tasks.body',
        'tasks.depends_on',
        'tasks.covers',
        'ref.external_id',
        'changes.state as change_state',
        'changes.draft as change_draft',
        'child.connection_id as child_connection',
        'child.external_id as child_id',
        'child.url as child_url',
        'child.key as child_key',
      ])
      .where('tasks.work_id', 'in', ids)
      .orderBy('tasks.position')
      .execute(),
    // Its PRs no task has, open or merged: its spec's (#772), from before the slices.
    db
      .selectFrom('changes')
      .innerJoin('external_refs as ref', (join) =>
        join.onRef('ref.entity_id', '=', 'changes.id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
      )
      .leftJoin('tasks', 'tasks.change_id', 'changes.id')
      .select(['changes.work_id', 'changes.linked_by', 'changes.state', 'ref.external_id', 'ref.url'])
      .where('changes.work_id', 'in', ids)
      .where('changes.state', 'in', ['open', 'merged'])
      .where('tasks.id', 'is', null)
      .orderBy('changes.created_at', 'desc')
      .execute(),
    // The ones linked by hand that closed without merging, and the one that replaced each (#956).
    db
      .selectFrom('changes')
      .innerJoin('external_refs as ref', (join) =>
        join.onRef('ref.entity_id', '=', 'changes.id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
      )
      .leftJoin('events', (join) =>
        join.onRef('events.entity_id', '=', 'changes.id').on('events.entity_type', '=', 'change').on('events.kind', '=', 'change.replaced'),
      )
      .select(['changes.work_id', 'ref.external_id', 'ref.url', 'events.payload'])
      .where('changes.work_id', 'in', ids)
      .where('changes.state', '=', 'closed')
      .where('changes.linked_by', 'is not', null)
      .orderBy('changes.created_at', 'desc')
      .execute(),
  ]);
  // Its open block (one at most, blocks_open): its sentence is what the
  // dashboard shows, with or without email (#503).
  const blockOf = new Map(blocks.map((b) => [b.entity_id, b]));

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
      .filter(
        (t, i) => t.work_id === work.id && isShownPart(t, work.options) && tasks.findIndex((o) => o.work_id === t.work_id && o.position === t.position) === i,
      )
      // A slice counts from 0; a task's position, from 1.
      .map((t) => ({
        index: t.position - 1,
        title: t.title,
        checked: t.state === 'merged',
        prNumber: prNumberIn(repo, t.external_id),
        ...(t.change_state !== null ? { change: { state: t.change_state as 'open' | 'merged' | 'closed', draft: t.change_draft === true } } : {}),
        ...(t.body !== null ? { dependsOn: t.depends_on.map((n) => n - 1) } : {}),
        ...(t.covers.length ? { covers: t.covers } : {}),
        // A commit for its published pull request (#1256) isn't the part being implemented.
        ...(t.staged_sha !== null && t.staged_pr === null
          ? {
              staged: stagedPhaseOfRow({
                title: t.staged_title,
                sha: t.staged_sha,
                reviewed_sha: t.staged_reviewed_sha,
                review_failed: t.staged_review_failed === true,
                presentation: t.staged_presentation,
              }),
            }
          : {}),
        ...(t.child_id && t.child_connection ? { issue: sliceIssue(work.slug, t.child_connection, t.child_id, t.child_url, t.child_key) } : {}),
      }));
    const prs = loose.filter((c) => c.work_id === work.id).flatMap((c) => prNumberIn(repo, c.external_id) ?? []);
    const past = tasks.filter((t) => t.work_id === work.id && !isShownPart(t, work.options)).flatMap((t) => prNumberIn(repo, t.external_id) ?? []);
    // The ones linked by hand (#945), several since #956: open or merged, then closed.
    const linked: LinkedView[] = [
      ...loose
        .filter((c) => c.work_id === work.id && c.linked_by !== null)
        .flatMap((c) => linkedView(repo, c.external_id, c.url, c.state === 'merged' ? 'merged' : 'open')),
      ...ended.filter((c) => c.work_id === work.id).flatMap((c) => linkedView(repo, c.external_id, c.url, 'closed', c.payload?.replacement)),
    ];
    const paused = (work.options as { paused?: WorkPause } | null)?.paused;
    const block = blockOf.get(work.id);

    return [
      {
        id: workItemId(key, work.slug),
        key,
        workId: work.id,
        ...(work.agent_connection_id !== null ? { agent: String(work.agent_connection_id) } : {}),
        ...(number !== undefined ? { number } : {}),
        title: work.title,
        url: ref?.url ?? '',
        status: blockOf.has(work.id) ? 'blocked' : work.state === 'in_progress' || work.state === 'in_review' ? 'in-progress' : 'other',
        ...(paused ? { paused } : {}),
        ...unassignedOf(work),
        ...(waits.has(String(work.id)) ? { waits: waits.get(String(work.id))! } : {}),
        ...(block?.detail ? { block: { reason: block.detail, url: ref?.url ?? '', at: new Date(block.created_at).toISOString() } } : {}),
        slices,
        ...(prs.length ? { prs } : {}),
        ...(past.length ? { past: [...new Set(past)] } : {}),
        ...(linked.length ? { linked } : {}),
        ...(work.state === 'new' ? { undelegated: true as const } : {}),
        ...(ref ? { tracker: { connectionId: ref.connection_id, kind: 'work', id: ref.external_id, ...(ref.url ? { url: ref.url } : {}) } } : {}),
      },
    ];
  });
}

interface ClosedWork {
  repo: string;
  key: string;
  workId: string;
  tracker: ExternalRef;
  pr?: number;
}

const WORK_ID = /^([\w-]+)\/([A-Za-z][A-Za-z0-9_]*-\d+)$/;

// A slice's issue, when its work is one of those: its page still opens too,
// with the slice's own PR. While the work goes on, the sidebar's read has it.
export async function closedSlice(db: Db, id: string, repos: string[]): Promise<ClosedWork | null> {
  const match = WORK_ID.exec(id);
  if (!match || !repos.length) return null;
  const [, slug, key] = match;

  const slice = await db
    .selectFrom('external_refs as child')
    .innerJoin('tasks', 'tasks.id', 'child.entity_id')
    .innerJoin('works', 'works.id', 'tasks.work_id')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('workspaces', 'workspaces.id', 'works.workspace_id')
    .leftJoin('workspace_slug_aliases as alias', 'alias.workspace_id', 'workspaces.id')
    .leftJoin('external_refs as pr', (join) =>
      join.onRef('pr.entity_id', '=', 'tasks.change_id').on('pr.entity_type', '=', 'change').on('pr.kind', '=', 'change'),
    )
    .select(['works.id', 'projects.repo', 'child.connection_id', 'child.external_id', 'child.url', 'pr.external_id as pr'])
    .where('child.entity_type', '=', 'task')
    .where('child.kind', '=', 'work')
    .where((eb) => eb.or([eb('child.key', '=', key), eb('child.external_id', '=', key)]))
    .where('works.state', 'in', ['done', 'discarded'])
    .where('projects.repo', 'in', repos)
    .where((eb) => eb.or([eb('workspaces.slug', '=', slug), eb('alias.slug', '=', slug)]))
    .executeTakeFirst();
  if (!slice) return null;

  const pr = prNumberIn(slice.repo, slice.pr);

  return {
    repo: slice.repo,
    key,
    workId: slice.id,
    tracker: { connectionId: slice.connection_id, kind: 'work', id: slice.external_id, ...(slice.url ? { url: slice.url } : {}) },
    ...(pr !== null ? { pr } : {}),
  };
}

// A work the sidebar no longer lists (done or discarded) by its dashboard
// id (`<workspace>/ENG-12`), so a link to it (a portal request's, a
// followed one's) still opens its page: its issue in the tracker and its
// last PR in `repo`, open or merged. Null when the model doesn't have it
// in one of `repos`.
export async function closedWork(db: Db, id: string, repos: string[]): Promise<ClosedWork | null> {
  const match = WORK_ID.exec(id);
  if (!match || !repos.length) return null;
  const [, slug, key] = match;

  const work = await db
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('workspaces', 'workspaces.id', 'works.workspace_id')
    .leftJoin('workspace_slug_aliases as alias', 'alias.workspace_id', 'workspaces.id')
    .select(['works.id', 'works.key', 'projects.repo', 'workspaces.issues_connection_id'])
    .where('works.key', '=', key)
    .where('works.state', 'in', ['done', 'discarded'])
    .where('projects.repo', 'in', repos)
    .where((eb) => eb.or([eb('workspaces.slug', '=', slug), eb('alias.slug', '=', slug)]))
    .executeTakeFirst();
  if (!work?.key) return null;

  const [refs, changes] = await Promise.all([
    db
      .selectFrom('external_refs')
      .select(['connection_id', 'external_id', 'url'])
      .where('entity_type', '=', 'work')
      .where('kind', '=', 'work')
      .where('entity_id', '=', work.id)
      .execute(),
    db
      .selectFrom('changes')
      .innerJoin('external_refs as ref', (join) =>
        join.onRef('ref.entity_id', '=', 'changes.id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
      )
      .select('ref.external_id')
      .where('changes.work_id', '=', work.id)
      .where('changes.state', 'in', ['open', 'merged'])
      .orderBy('changes.created_at', 'desc')
      .execute(),
  ]);
  const ref = refs.find((r) => r.connection_id === work.issues_connection_id) ?? refs.find((r) => r.external_id === work.key) ?? refs[0];
  if (!ref) return null;
  const pr = changes.map((c) => prNumberIn(work.repo, c.external_id)).find((n): n is number => n !== null);

  return {
    repo: work.repo,
    key: work.key,
    workId: work.id,
    tracker: { connectionId: ref.connection_id, kind: 'work', id: ref.external_id, ...(ref.url ? { url: ref.url } : {}) },
    ...(pr !== undefined ? { pr } : {}),
  };
}

// The model's work a PR of `repo` belongs to (any of its slices), or null.
export async function workOfChange(db: Db, repo: string, pr: number): Promise<string | null> {
  const row = await db
    .selectFrom('changes')
    .innerJoin('external_refs as ref', (join) =>
      join.onRef('ref.entity_id', '=', 'changes.id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
    )
    .select('changes.work_id')
    .where('ref.external_id', '=', refKey(repo, pr))
    .where('changes.work_id', 'is not', null)
    .executeTakeFirst();

  return row?.work_id ?? null;
}

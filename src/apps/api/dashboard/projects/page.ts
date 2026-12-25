import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { ordersOf } from '@domains/model/groups/store.js';
import type { OpenWait, Wait } from '@domains/model/groups/types.js';
import { workItemId } from '@domains/model/keys.js';
import type { StoredProject } from '@domains/model/projects/store.js';
import { projectViews, type ProjectIssueView, type ProjectView } from './view.js';

// A project's page (#954), besides what the sidebar has of it: what goes on
// with each of its issues, and the order of the ones delegated together (#1146).

export interface WaitView {
  item: string;
  key: string;
  why: string;
  from: Wait['source'];
  // Who said it, when a person did, and what the reading found against it.
  by?: string;
  against?: string;
}

export interface PageIssueView extends ProjectIssueView {
  // Its order isn't known yet; it waits for another; it waits for a slot;
  // an agent is on it; its change waits for a person.
  now: 'ordering' | 'waiting' | 'queued' | 'running' | 'review' | null;
  // What the agent on it does.
  run?: { taskType: string; sliceIndex?: number; prNumber?: number };
  waits: WaitView[];
}

export interface OrderView {
  state: 'ordering' | 'ready' | 'failed';
  items: string[];
}

export interface ProjectPageView extends Omit<ProjectView, 'issues'> {
  issues: PageIssueView[];
  body: string;
  // How many of its repo go at once.
  slots: number;
  order: OrderView | null;
}

export function waitView(wait: Wait, workspace: string, by: string): WaitView {
  return {
    item: workItemId(wait.needsKey, workspace),
    key: wait.needsKey,
    why: wait.why,
    from: wait.source,
    ...(wait.source === 'person' ? { by } : {}),
    ...(wait.against ? { against: wait.against } : {}),
  };
}

export async function projectPage(db: Db, project: StoredProject & { followed: boolean }, entry: RepoEntry | undefined): Promise<ProjectPageView | null> {
  const [view] = await projectViews(db, [project]);
  if (!view) return null;

  const ids = new Map(project.children.map((c) => [c.key, c.ref.id]));
  const [{ groups, waits }, works] = await Promise.all([ordersOf(db, project.id), worksNow(db, project)]);
  const unordered = new Set(groups.filter((g) => g.state !== 'ready').flatMap((g) => g.items.map((i) => i.externalId)));
  const issues = view.issues.map((issue): PageIssueView => {
    const id = ids.get(issue.key)!;
    const work = works.get(id);
    const mine = waits.filter((w) => w.issue === id);
    const now = work ? nowOf(work, { unordered: unordered.has(id), waits: mine }) : null;

    return {
      ...issue,
      now,
      ...(now === 'running' && work?.run ? { run: work.run } : {}),
      // Once it began, it doesn't wait for anything.
      waits: !work || work.state === 'ready' ? mine.map((w) => waitView(w, view.workspace, w.by)) : [],
    };
  });

  return {
    ...view,
    issues,
    body: project.body,
    slots: entry?.concurrency ?? config.tickConcurrency,
    order: orderOf(groups, issues, ids),
  };
}

interface WorkNow {
  state: string;
  paused: boolean;
  run: PageIssueView['run'] | null;
}

function nowOf(work: WorkNow, { unordered, waits }: { unordered: boolean; waits: OpenWait[] }): PageIssueView['now'] {
  if (work.run) return 'running';
  if (work.state === 'in_review') return 'review';
  if (work.state !== 'ready' || work.paused) return null;
  if (unordered) return 'ordering';

  return waits.length ? 'waiting' : 'queued';
}

// The order to say on the page: while one is worked out or couldn't be, that
// one; then, the ones with something still to start.
function orderOf(groups: Awaited<ReturnType<typeof ordersOf>>['groups'], issues: PageIssueView[], ids: Map<string, string>): OrderView | null {
  const itemsOf = (of: typeof groups) => {
    const theirs = new Set(of.flatMap((g) => g.items.map((i) => i.externalId)));

    return issues.filter((i) => theirs.has(ids.get(i.key)!) && i.open && !i.done && i.delegated).map((i) => i.item);
  };
  for (const [state, shown] of [
    ['reading', 'ordering'],
    ['failed', 'failed'],
  ] as const) {
    const items = itemsOf(groups.filter((g) => g.state === state));
    if (items.length) return { state: shown, items };
  }

  const waiting = new Set(issues.filter((i) => i.now === 'waiting').map((i) => i.item));
  const items = itemsOf(groups.filter((g) => itemsOf([g]).some((i) => waiting.has(i))));

  return items.length ? { state: 'ready', items } : null;
}

// ronin's works of its issues, by their id in the tracker, with the run going on in each.
async function worksNow(db: Db, project: StoredProject): Promise<Map<string, WorkNow>> {
  const ids = project.children.map((c) => c.ref.id);
  if (!ids.length) return new Map();
  const works = await db
    .selectFrom('external_refs as ref')
    .innerJoin('works', 'works.id', 'ref.entity_id')
    .select(['ref.external_id', 'works.id', 'works.state', 'works.options'])
    .where('ref.entity_type', '=', 'work')
    .where('ref.kind', '=', 'work')
    .where('ref.connection_id', '=', project.connectionId)
    .where('ref.external_id', 'in', ids)
    .execute();
  if (!works.length) return new Map();

  // One left without its end, because its process died, doesn't count past a day.
  const runs = await db
    .selectFrom('runs')
    .select(['work_id', 'task_type', 'slice_index', 'pr_number'])
    .where(
      'work_id',
      'in',
      works.map((w) => w.id),
    )
    .where('ended_at', 'is', null)
    .where('started_at', '>', new Date(Date.now() - 24 * 3600e3))
    .orderBy('started_at')
    .execute();

  return new Map(
    works.map((w) => {
      const run = runs.filter((r) => r.work_id === w.id).at(-1);

      return [
        w.external_id,
        {
          state: w.state,
          paused: Boolean((w.options as { paused?: unknown } | null)?.paused),
          run: run
            ? {
                taskType: run.task_type,
                ...(run.slice_index === null ? {} : { sliceIndex: Number(run.slice_index) }),
                ...(run.pr_number === null ? {} : { prNumber: Number(run.pr_number) }),
              }
            : null,
        },
      ];
    }),
  );
}

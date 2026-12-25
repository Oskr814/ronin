import { isShownPart, shownParts } from '@domains/model/resume.js';
import { sql, type SqlBool } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { GITHUB_KEY, workItemId } from '@domains/model/keys.js';

// A spec and its parts, as its one chat shows them (#1209), from the model:
// which are closed, which is in progress, and what each of the rest waits
// for. Each keeps a conversation of its own (parts-store.ts), so its branch,
// its sessions and its cards stay apart. Only a spec with two parts or more:
// an issue done in one go has a single conversation already.

export type PartState =
  // The spec, once it has parts.
  | 'approved'
  | 'merged'
  | 'discarded'
  // The one ronin implements, or the first with an open change, or the next it can start.
  | 'current'
  // Another with an open change.
  | 'open'
  | 'waiting'
  | 'next';

export interface SpecPart {
  // From 1; null, the spec itself.
  position: number | null;
  title: string;
  // The item its page opens: its issue, or its change when it has none. Null before it has either.
  page: string | null;
  // Every item that opens its conversation: its issue and its changes.
  items: string[];
  state: PartState;
  // The part it waits for, while it does.
  waitsFor: number | null;
  // Its change is open: ronin has a branch to change.
  open: boolean;
}

export interface SpecThread {
  work: string;
  // The spec's page, and its title.
  item: string;
  title: string;
  // The spec first, then its parts in order.
  parts: SpecPart[];
  // How many parts it has, and the one in progress.
  total: number;
  current: number | null;
}

const CLOSED: PartState[] = ['approved', 'merged', 'discarded'];

export const isClosed = (part: Pick<SpecPart, 'state'>) => CLOSED.includes(part.state);

export const partName = (part: Pick<SpecPart, 'position'>) => (part.position === null ? 'Spec' : `Parte ${part.position}`);

// How it stands, as the page says it after its name.
export function partSays(part: Pick<SpecPart, 'state' | 'waitsFor'>): string {
  switch (part.state) {
    case 'approved':
      return 'aprobado';
    case 'merged':
      return 'mergeada';
    case 'discarded':
      return 'descartada';
    case 'current':
      return 'en curso';
    case 'open':
      return 'abierta';
    case 'waiting':
      return `espera la parte ${part.waitsFor}`;
    case 'next':
      return 'por empezar';
  }
}

export const partOf = (thread: SpecThread, items: string[]): SpecPart | null => thread.parts.find((p) => p.items.some((i) => items.includes(i))) ?? null;

export const currentPart = (thread: SpecThread): SpecPart | null =>
  thread.current === null ? null : (thread.parts.find((p) => p.position === thread.current) ?? null);

export interface TaskRow {
  position: number;
  title: string;
  state: string;
  // The parts it needs; null in a plan from before they were kept: the one before it.
  needs: number[] | null;
  change: string | null;
  items: string[];
}

// The parts as they stand, from the plan's tasks in order.
export function partsFrom(tasks: TaskRow[]): { parts: SpecPart[]; current: number | null } {
  const ended = new Set(tasks.filter((t) => t.state === 'merged' || t.state === 'discarded').map((t) => t.position));
  const left = tasks.filter((t) => !ended.has(t.position));
  const waits = (t: TaskRow) => (t.needs ?? [t.position - 1]).filter((n) => n > 0 && !ended.has(n)).at(-1) ?? null;
  const current = left.find((t) => t.state === 'in_progress') ?? left.find((t) => t.change === 'open') ?? left.find((t) => waits(t) === null) ?? null;

  const stateOf = (t: TaskRow): PartState => {
    if (t.state === 'merged' || t.state === 'discarded') return t.state;
    if (t === current) return 'current';
    if (t.change === 'open') return 'open';

    return waits(t) === null ? 'next' : 'waiting';
  };

  return {
    parts: tasks.map((t) => {
      const state = stateOf(t);

      return {
        position: t.position,
        title: t.title,
        page: t.items[0] ?? null,
        items: t.items,
        state,
        waitsFor: state === 'waiting' ? waits(t) : null,
        open: t.change === 'open' && !ended.has(t.position),
      };
    }),
    current: current?.position ?? null,
  };
}

// The work any of these items is of: its own issue, a part's, or one of its changes.
export async function workOfItems(db: Db, repo: string, items: string[]) {
  if (!items.length) return undefined;

  const keys = sql.join(items);

  return db
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('workspaces', 'workspaces.id', 'works.workspace_id')
    .select(['works.id', 'works.key', 'works.title', 'works.options', 'workspaces.slug'])
    .where('projects.repo', '=', repo)
    .where(
      sql<SqlBool>`(
        works.key in (${keys}) or workspaces.slug || '/' || works.key in (${keys})
        or exists (
          select 1 from tasks t join external_refs r on r.entity_id = t.id and r.entity_type = 'task' and r.kind = 'work'
          where t.work_id = works.id and (r.external_id in (${keys}) or workspaces.slug || '/' || coalesce(r.key, r.external_id) in (${keys}))
        )
        or exists (
          select 1 from changes c join external_refs r on r.entity_id = c.id and r.entity_type = 'change' and r.kind = 'change'
          where c.work_id = works.id and r.external_id in (${keys})
        )
      )`,
    )
    .orderBy('works.created_at', 'desc')
    .limit(1)
    .executeTakeFirst();
}

// A repo's works with parts, by their key: the ones that go on, and the ones that ended lately.
export async function specsOf(db: Db, repo: string): Promise<string[]> {
  const rows = await db
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .select('works.key')
    .where('projects.repo', '=', repo)
    .where('works.key', 'is not', null)
    .where((eb) => eb.or([eb('works.state', 'not in', ['done', 'discarded']), eb('works.updated_at', '>', sql<Date>`now() - interval '7 days'`)]))
    .where((eb) =>
      eb(
        eb
          .selectFrom('tasks')
          .select((t) => t.fn.countAll<number>().as('n'))
          .whereRef('tasks.work_id', '=', 'works.id')
          .where(shownParts),
        '>',
        1,
      ),
    )
    .execute();

  return rows.flatMap((r) => r.key ?? []);
}

// The spec any of these items is of, with its parts; null for an item that's
// no spec's, or one of a spec without parts yet. Also one that's done: its
// chat is still one.
export async function threadOf(db: Db, repo: string, items: string[]): Promise<SpecThread | null> {
  const work = await workOfItems(db, repo, items);
  if (!work?.key) return null;

  const [tasks, loose] = await Promise.all([
    db
      .selectFrom('tasks')
      .leftJoin('changes', 'changes.id', 'tasks.change_id')
      .leftJoin('external_refs as pr', (join) =>
        join.onRef('pr.entity_id', '=', 'tasks.change_id').on('pr.entity_type', '=', 'change').on('pr.kind', '=', 'change'),
      )
      .leftJoin('external_refs as child', (join) =>
        join.onRef('child.entity_id', '=', 'tasks.id').on('child.entity_type', '=', 'task').on('child.kind', '=', 'work'),
      )
      .select(['tasks.position', 'tasks.title', 'tasks.state', 'tasks.body', 'tasks.depends_on', 'changes.state as change'])
      .select(['pr.external_id as pr', 'child.external_id as child', 'child.key as child_key'])
      .where('tasks.work_id', '=', work.id)
      .orderBy('tasks.position')
      .execute(),
    // Its changes no part has: the spec's own.
    db
      .selectFrom('changes')
      .innerJoin('external_refs as pr', (join) =>
        join.onRef('pr.entity_id', '=', 'changes.id').on('pr.entity_type', '=', 'change').on('pr.kind', '=', 'change'),
      )
      .leftJoin('tasks', 'tasks.change_id', 'changes.id')
      .select('pr.external_id')
      .where('changes.work_id', '=', work.id)
      .where('tasks.id', 'is', null)
      .execute(),
  ]);
  const rows = tasks.filter((t, i) => isShownPart(t, work.options) && tasks.findIndex((o) => o.position === t.position) === i);
  if (rows.length < 2) return null;

  const item = workItemId(work.key, work.slug);
  const { parts, current } = partsFrom(
    rows.map((t) => {
      const child = t.child_key ?? t.child;

      return {
        position: t.position,
        title: t.title,
        state: t.state,
        needs: t.body !== null ? t.depends_on : null,
        change: t.change,
        items: [...(child ? [workItemId(child, work.slug)] : []), ...(t.pr && GITHUB_KEY.test(t.pr) ? [t.pr] : [])],
      };
    }),
  );
  const spec: SpecPart = {
    position: null,
    title: work.title,
    page: item,
    items: [item, ...loose.map((c) => c.external_id)],
    state: 'approved',
    waitsFor: null,
    open: false,
  };

  return { work: work.id, item, title: work.title, parts: [spec, ...parts], total: parts.length, current };
}

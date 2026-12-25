import { enqueueWrite } from '@domains/model/outbox/outbox.js';
import type { WorkAssignment } from '@domains/model/outbox/types.js';
import type { Querier } from '@domains/model/work/types.js';
import type { TaskView, WorkReflection } from '@platform/integrations/contract/issues.js';
import { BLOCK_CLOSED_OUTSIDE, REFLECTED_BLOCK_REASONS } from './keys.js';

// What the tracker shows of a work comes from the model (#501, §8 step 3;
// in every installation since plan B's B2c): its state, and whether it has
// an open block a person acts on (REFLECTED_BLOCK_REASONS: the one a person
// puts or ronin escalates, not the quota's, nor the import's work without a
// responsible). GitHub Issues only opens and closes the issue (#970): it
// doesn't show a block. The model's writes (writes.ts)
// call this in the transaction of each write, and the outbox sends it
// (issues.reflectState); the tracker writes only the difference.

export interface ReflectedWork {
  id: string;
  // The connection of its issue, and the issue's id there (owner/repo#N).
  connectionId: string;
  externalId: string;
}

// Where the work's state is shown: its issue on the issues integration of
// its workspace. A work can also have an issue on another connection (the
// GitHub issue of a workspace that moved to Linear): that one isn't the
// tracker's, and a write there only fails and blocks the work. Null when
// the work has no issue on the workspace's tracker. A workspace that chose
// none yet keeps the issue it was given.
export async function trackerRef(trx: Querier, work: ReflectedWork): Promise<ReflectedWork | null> {
  const row = await trx
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .select('workspaces.issues_connection_id')
    .where('works.id', '=', work.id)
    .executeTakeFirst();
  const tracker = row?.issues_connection_id ?? null;
  if (tracker === null || String(tracker) === String(work.connectionId)) return work;

  const ref = await trx
    .selectFrom('external_refs')
    .select('external_id')
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('kind', '=', 'work')
    .where('connection_id', '=', String(tracker))
    .executeTakeFirst();

  return ref ? { id: work.id, connectionId: String(tracker), externalId: ref.external_id } : null;
}

// Queues the work's reflection, on its workspace's tracker (trackerRef),
// unless it's the one queued last: a write that didn't move its state or
// its block queues nothing. Returns whether it queued one.
// `shown`: a state to show instead of the work's own, without moving it (a
// spec's conversation, #772, shows In Progress and In Review while the
// work waits for its spec).
export async function reflectWork(trx: Querier, given: ReflectedWork, shown?: WorkReflection['state']): Promise<boolean> {
  const work = await trackerRef(trx, given);
  if (!work) return false;

  // Closed outside, the tracker already shows it closed: what ronin writes
  // of it meanwhile (a run still going) would open it again.
  const closedOutside = await trx
    .selectFrom('blocks')
    .select('id')
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('reason', '=', BLOCK_CLOSED_OUTSIDE)
    .where('resolved_at', 'is', null)
    .executeTakeFirst();
  if (closedOutside) return false;

  const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
  const block = await trx
    .selectFrom('blocks')
    .select('id')
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('reason', 'in', REFLECTED_BLOCK_REASONS)
    .where('resolved_at', 'is', null)
    .executeTakeFirst();
  const reflection: WorkReflection = { state: shown ?? state, blocked: block !== undefined };

  const last = await trx
    .selectFrom('outbox')
    .select(['id', 'payload'])
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('operation', '=', 'issues.reflectState')
    .orderBy('id', 'desc')
    .executeTakeFirst();
  const lastReflection = (last?.payload as { reflection?: WorkReflection } | undefined)?.reflection;
  if (lastReflection && lastReflection.state === reflection.state && lastReflection.blocked === reflection.blocked) return false;

  // After the last one: two passes that reflect the same at once queue it once.
  const { created } = await enqueueWrite(trx, {
    connectionId: work.connectionId,
    operation: 'issues.reflectState',
    payload: { ref: { connectionId: work.connectionId, kind: 'work', id: work.externalId }, reflection },
    key: `reflect:${work.id}:after-${last?.id ?? 0}`,
    onBehalfOf: null,
    concerns: { type: 'work', id: work.id },
  });

  return created;
}

// Queues the tasks the tracker shows (B3: the model has them, and GitHub
// Issues shows them as its checklist, or as sub-issues with their detail, #1002), unless they're the ones queued last.
// Only for a work whose tracker shows tasks: the outbox fails the operation
// on one that doesn't. `work` is the issue the caller knows shows them: if
// that isn't on the workspace's tracker, nothing is queued. Returns whether
// it queued them.
export async function reflectWorkTasks(trx: Querier, work: ReflectedWork): Promise<boolean> {
  const tracker = await trackerRef(trx, work);
  if (tracker?.connectionId !== work.connectionId) return false;

  const rows = await trx
    .selectFrom('tasks')
    .leftJoin('external_refs as ref', (join) =>
      join.onRef('ref.entity_id', '=', 'tasks.change_id').on('ref.entity_type', '=', 'change').on('ref.kind', '=', 'change'),
    )
    .select(['tasks.id', 'tasks.position', 'tasks.title', 'tasks.body', 'tasks.depends_on', 'tasks.state', 'ref.external_id'])
    .where('tasks.work_id', '=', work.id)
    // One done again as another (resume.ts): the tracker shows that one.
    .where('tasks.state', '!=', 'discarded')
    .orderBy('tasks.position')
    .execute();
  // With its detail (#1002): a tracker with child works makes one of each.
  const tasks: TaskView[] = rows.map((r) => ({
    position: r.position,
    title: r.title,
    state: r.state,
    change: r.external_id ?? null,
    key: r.id,
    body: r.body,
    dependsOn: r.depends_on,
  }));

  const last = await trx
    .selectFrom('outbox')
    .select(['id', 'payload'])
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('operation', '=', 'issues.reflectTasks')
    .orderBy('id', 'desc')
    .executeTakeFirst();
  const lastTasks = (last?.payload as { tasks?: TaskView[] } | undefined)?.tasks ?? [];
  // Field by field: the payload comes back from jsonb with its keys in another order.
  const same = (a: TaskView[], b: TaskView[]) => JSON.stringify(a.map(fieldsOf)) === JSON.stringify(b.map(fieldsOf));
  if (same(lastTasks, tasks)) return false;

  // The new ones, to the work's responsible (#1371), where it's known who they are.
  const { options } = await trx.selectFrom('works').select('options').where('id', '=', work.id).executeTakeFirstOrThrow();
  const assignment = (options as { assignment?: WorkAssignment }).assignment;
  const assignee = assignment?.state === 'rejected' ? undefined : assignment?.who;

  const { created } = await enqueueWrite(trx, {
    connectionId: work.connectionId,
    operation: 'issues.reflectTasks',
    payload: { ref: { connectionId: work.connectionId, kind: 'work', id: work.externalId }, tasks, ...(assignee ? { assignee } : {}) },
    key: `tasks:${work.id}:after-${last?.id ?? 0}`,
    onBehalfOf: null,
    concerns: { type: 'work', id: work.id },
  });

  return created;
}

function fieldsOf(t: TaskView): unknown[] {
  return [t.position, t.title, t.state, t.change ?? null, t.key ?? null, t.body ?? null, t.dependsOn ?? []];
}

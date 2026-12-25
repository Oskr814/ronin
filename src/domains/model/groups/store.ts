import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { TrackedWorker } from '@platform/workers/tracked.js';
import { openWait } from './held.js';
import { withoutCycles } from './waits.js';
import type { NewGroup, OpenWait, Wait, WorkGroup } from './types.js';

// The groups of issues delegated together (#1146, migration 0129). A group
// is there before its issues are works, so none starts in between.

const BLOCKED_THERE = 'Marcado como bloqueado en su tracker';

// Its row, with its issues and what the tracker says of them. One issue
// alone has nothing to work out: it's ready, and waits only for that. An
// issue in an earlier group leaves it: only the last one counts.
export async function createGroup(db: Db, group: NewGroup): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const ids = group.items.map((i) => i.externalId);
    if (!group.preview) {
      await trx
        .deleteFrom('work_group_items')
        .where('connection_id', '=', group.connectionId)
        .where('external_id', 'in', ids)
        .where('group_id', 'in', (eb) => eb.selectFrom('work_groups').select('id').where('preview', '=', false))
        .execute();
    }

    const { id } = await trx
      .insertInto('work_groups')
      .values({
        tracker_project_id: group.projectId,
        repo: group.repo,
        asked_by: group.by,
        said: group.said,
        state: group.items.length > 1 ? 'reading' : 'ready',
        preview: group.preview,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('work_group_items')
      .values(group.items.map((i) => ({ group_id: id, connection_id: group.connectionId, external_id: i.externalId, key: i.key })))
      .execute();

    // Only the project's issues: another one's, ronin doesn't follow.
    const { children } = await trx.selectFrom('tracker_projects').select('children').where('id', '=', group.projectId).executeTakeFirstOrThrow();
    const keys = new Map((children as Array<{ ref: { id: string }; key: string }>).map((c) => [c.ref.id, c.key]));
    const said = group.blockers
      .filter((b) => ids.includes(b.work) && keys.has(b.needs))
      .map((b): Wait => ({ issue: b.work, needs: b.needs, needsKey: keys.get(b.needs)!, why: BLOCKED_THERE, source: 'tracker' }));
    await writeWaits(trx, id, withoutCycles(said, await waitsOfOthers(trx, group.projectId, id)));

    return id;
  });
}

async function writeWaits(trx: Db, group: number, waits: Wait[]): Promise<void> {
  if (!waits.length) return;

  await trx
    .insertInto('work_waits')
    .values(
      waits.map((w) => ({
        group_id: group,
        external_id: w.issue,
        needs_external_id: w.needs,
        needs_key: w.needsKey,
        why: w.why,
        source: w.source,
        against: w.against ?? null,
      })),
    )
    .execute();
}

// What the project's other groups wait for: with it, a new wait can't close a circle.
async function waitsOfOthers(db: Db, projectId: string, group: number): Promise<Array<Pick<Wait, 'issue' | 'needs'>>> {
  return db
    .selectFrom('work_waits')
    .innerJoin('work_groups', 'work_groups.id', 'work_waits.group_id')
    .select(['work_waits.external_id as issue', 'work_waits.needs_external_id as needs'])
    .where('work_groups.tracker_project_id', '=', projectId)
    .where('work_groups.preview', '=', false)
    .where('work_groups.id', '!=', group)
    .where('work_waits.skipped_at', 'is', null)
    .where(openWait)
    .execute();
}

export async function getGroup(db: Db, number: number): Promise<WorkGroup | null> {
  return (await groupsWhere(db, { number }))[0] ?? null;
}

// The ones whose reading isn't done: what the tick checks has its worker.
export const readingGroups = (db: Db): Promise<WorkGroup[]> => groupsWhere(db, { reading: true });

async function groupsWhere(db: Db, by: { number: number } | { reading: true } | { projectId: string }): Promise<WorkGroup[]> {
  const rows = await db
    .selectFrom('work_groups')
    .selectAll()
    .$if('number' in by, (q) => q.where('id', '=', (by as { number: number }).number))
    .$if('reading' in by, (q) => q.where('state', '=', 'reading'))
    .$if('projectId' in by, (q) => q.where('tracker_project_id', '=', (by as { projectId: string }).projectId).where('preview', '=', false))
    .orderBy('id')
    .execute();
  if (!rows.length) return [];

  const ids = rows.map((r) => r.id);
  const [items, waits] = await Promise.all([
    db.selectFrom('work_group_items').selectAll().where('group_id', 'in', ids).orderBy('key').execute(),
    db.selectFrom('work_waits').selectAll().where('group_id', 'in', ids).orderBy('needs_key').execute(),
  ]);

  return rows.map((r) => ({
    number: r.id,
    projectId: String(r.tracker_project_id),
    repo: r.repo,
    by: r.asked_by,
    said: r.said,
    state: r.state,
    preview: r.preview,
    error: r.error,
    ...(r.worker ? { worker: r.worker as TrackedWorker } : {}),
    updatedAt: new Date(r.updated_at).toISOString(),
    items: items.filter((i) => i.group_id === r.id).map((i) => ({ externalId: i.external_id, key: i.key })),
    waits: waits.filter((w) => w.group_id === r.id).map(waitOf),
  }));
}

const waitOf = (w: {
  external_id: string;
  needs_external_id: string;
  needs_key: string;
  why: string;
  source: Wait['source'];
  against: string | null;
}): Wait => ({
  issue: w.external_id,
  needs: w.needs_external_id,
  needsKey: w.needs_key,
  why: w.why,
  source: w.source,
  ...(w.against ? { against: w.against } : {}),
});

const touched = () => ({ updated_at: new Date().toISOString() });

export async function noteWorker(db: Db, number: number, worker: TrackedWorker | null): Promise<void> {
  await db
    .updateTable('work_groups')
    .set({ worker: worker ? JSON.stringify(worker) : null, ...touched() })
    .where('id', '=', number)
    .execute();
}

// What the reading found, besides what the tracker said. Nothing if someone
// started it without order meanwhile.
export async function saveOrder(db: Db, number: number, found: Wait[]): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const group = await trx
      .selectFrom('work_groups')
      .select(['tracker_project_id'])
      .where('id', '=', number)
      .where('state', '=', 'reading')
      .forUpdate()
      .executeTakeFirst();
    if (!group) return false;

    const items = new Set((await trx.selectFrom('work_group_items').select('external_id').where('group_id', '=', number).execute()).map((i) => i.external_id));
    const had = (await trx.selectFrom('work_waits').selectAll().where('group_id', '=', number).execute()).map(waitOf);
    const others = await waitsOfOthers(trx, group.tracker_project_id, number);
    const kept = withoutCycles(
      found.filter((w) => items.has(w.issue)),
      [...others, ...had],
    );
    await writeWaits(trx, number, kept);
    await trx
      .updateTable('work_groups')
      .set({ state: 'ready', error: null, worker: null, ...touched() })
      .where('id', '=', number)
      .execute();

    return true;
  });
}

export async function failOrder(db: Db, number: number, error: string): Promise<void> {
  await db
    .updateTable('work_groups')
    .set({ state: 'failed', error, worker: null, ...touched() })
    .where('id', '=', number)
    .where('state', '=', 'reading')
    .execute();
}

// The project's failed ones, to read again; returns their numbers.
export async function retryOrders(db: Db, projectId: string): Promise<number[]> {
  const rows = await db
    .updateTable('work_groups')
    .set({ state: 'reading', error: null, ...touched() })
    .where('tracker_project_id', '=', projectId)
    .where('state', '=', 'failed')
    .where('preview', '=', false)
    .returning('id')
    .execute();

  return rows.map((r) => r.id);
}

// Whoever knows better: these issues start without waiting. In a group
// whose order couldn't be worked out, that's the group without one. Returns their repos.
export async function startAnyway(db: Db, projectId: string, externalIds: string[], by: string): Promise<string[]> {
  if (!externalIds.length) return [];

  return db.transaction().execute(async (trx) => {
    const groups = (
      await trx
        .selectFrom('work_group_items')
        .innerJoin('work_groups', 'work_groups.id', 'work_group_items.group_id')
        .select(['work_groups.id', 'work_groups.state', 'work_groups.repo'])
        .distinct()
        .where('work_groups.tracker_project_id', '=', projectId)
        .where('work_groups.preview', '=', false)
        .where('work_group_items.external_id', 'in', externalIds)
        .execute()
    ).filter((g) => g.state !== 'reading');
    if (!groups.length) return [];

    const failed = groups.filter((g) => g.state === 'failed').map((g) => g.id);
    if (failed.length)
      await trx
        .updateTable('work_groups')
        .set({ state: 'ready', ...touched() })
        .where('id', 'in', failed)
        .execute();
    await trx
      .updateTable('work_waits')
      .set({ skipped_at: new Date().toISOString(), skipped_by: by })
      .where(
        'group_id',
        'in',
        groups.map((g) => g.id),
      )
      .where('external_id', 'in', externalIds)
      .where('skipped_at', 'is', null)
      .execute();

    return [...new Set(groups.map((g) => g.repo))];
  });
}

// The ones that couldn't be delegated leave the group; without any left, it goes.
export async function leaveGroup(db: Db, number: number, externalIds: string[]): Promise<void> {
  if (!externalIds.length) return;

  await db.deleteFrom('work_group_items').where('group_id', '=', number).where('external_id', 'in', externalIds).execute();
  await db
    .deleteFrom('work_groups')
    .where('id', '=', number)
    .where(({ not, exists, selectFrom }) => not(exists(selectFrom('work_group_items').select('external_id').where('group_id', '=', number))))
    .execute();
}

// A preview read before delegating, of the same issues and with the same
// said: it's the group now, with what it found or while it still reads.
export async function takePreview(db: Db, group: NewGroup): Promise<number | null> {
  const ids = group.items.map((i) => i.externalId).sort();
  const row = await db
    .selectFrom('work_groups')
    .select('id')
    .where('tracker_project_id', '=', group.projectId)
    .where('repo', '=', group.repo)
    .where('asked_by', '=', group.by)
    .where('said', '=', group.said)
    .where('preview', '=', true)
    .where('state', '!=', 'failed')
    .where('created_at', '>', sql<Date>`now() - interval '1 hour'`)
    .where(
      sql<boolean>`(select array_agg(i.external_id order by i.external_id collate "C") from work_group_items i where i.group_id = work_groups.id) = ${ids}::text[]`,
    )
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!row) return null;

  await db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom('work_group_items')
      .where('connection_id', '=', group.connectionId)
      .where('external_id', 'in', ids)
      .where('group_id', 'in', (eb) => eb.selectFrom('work_groups').select('id').where('preview', '=', false))
      .execute();
    await trx
      .updateTable('work_groups')
      .set({ preview: false, ...touched() })
      .where('id', '=', row.id)
      .execute();
  });

  return row.id;
}

// The previews nobody delegated, a day later.
export async function forgetPreviews(db: Db): Promise<void> {
  await db
    .deleteFrom('work_groups')
    .where('preview', '=', true)
    .where('created_at', '<', sql<Date>`now() - interval '1 day'`)
    .execute();
}

// A project's groups, and what each of its issues still waits for.
export async function ordersOf(db: Db, projectId: string): Promise<{ groups: WorkGroup[]; waits: OpenWait[] }> {
  const [groups, waits] = await Promise.all([
    groupsWhere(db, { projectId }),
    db
      .selectFrom('work_waits')
      .innerJoin('work_groups', 'work_groups.id', 'work_waits.group_id')
      .selectAll('work_waits')
      .select('work_groups.asked_by')
      .where('work_groups.tracker_project_id', '=', projectId)
      .where('work_groups.preview', '=', false)
      .where('work_waits.skipped_at', 'is', null)
      .where(openWait)
      .orderBy('work_waits.needs_key')
      .execute(),
  ]);

  return { groups, waits: waits.map((w) => ({ ...waitOf(w), group: w.group_id, by: w.asked_by })) };
}

// The keys each work of `repo` still waits for, by the work's id; none while
// its order is worked out.
export async function waitsOfWorks(db: Db, repo: string): Promise<Map<string, string[]>> {
  const { rows } = await sql<{ work: string; keys: string[] | null }>`
    select ref.entity_id::text as work,
      array_agg(work_waits.needs_key order by work_waits.needs_key) filter (where work_waits.needs_key is not null) as keys
    from work_group_items item
    join work_groups on work_groups.id = item.group_id and not work_groups.preview and work_groups.repo = ${repo}
    join external_refs ref on ref.entity_type = 'work' and ref.kind = 'work'
      and ref.connection_id = item.connection_id and ref.external_id = item.external_id
    join works on works.id = ref.entity_id and works.state = 'ready'
    left join work_waits on work_waits.group_id = item.group_id and work_waits.external_id = item.external_id
      and work_waits.skipped_at is null and ${openWait}
    where work_groups.state != 'ready' or work_waits.needs_key is not null
    group by ref.entity_id`.execute(db);

  return new Map(rows.map((r) => [r.work, r.keys ?? []]));
}

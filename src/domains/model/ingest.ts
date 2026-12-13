import type { Db } from '@platform/db/db.js';
import type { WorkState } from '@platform/db/schema.js';
import type { ExternalWork, IssuesIntegration, WorkReflection } from '@platform/integrations/contract/issues.js';
import { log } from '@platform/logger.js';
import { openBlock, resolveBlock } from '@domains/model/work/blocks.js';
import type { EventContext, Querier } from '@domains/model/work/types.js';
import { recordEvent } from '@domains/model/work/events.js';
import { moveWork } from '@domains/model/work/work.js';
import { BLOCK_CLOSED_OUTSIDE, BLOCK_LABELED, GITHUB_KEY, NON_STOPPING_BLOCK_REASONS, refOfTarget } from './keys.js';
import type { WorkTarget, TickWork, WorkingWork } from './types.js';
import { reflectWork } from './reflect.js';

// What happened outside, in the tracker, to the works of a repo, whose
// labels are the model's reflection (#501, §8 step 3), read with the issues connection's cursor
// (changedSince, sync_cursors) and applied to the model:
// - A person took ronin:blocked off, or put it: the `labeled` block
//   resolves or opens, as when the labels were the state.
// - The issue was closed while being worked: a `closed_outside` block,
//   which stops the planner. The tick finishes it as it always did, once
//   no PR of its is open (finishClosedOutside): done, or discarded when it
//   was closed as not planned. Reopened before that, the block resolves.
// - A work never delegated (a team's portal request, #838) closed there: it
//   ends right away, done or discarded as it was closed. Nothing of ronin's
//   waits on it.
// - A person renamed it, or put or took off ronin:stack-prs: its title and
//   its stackPrs option follow (what the hourly import brought, #838).
//   ronin never writes either, so nothing of its own comes back here.
// What ronin itself wrote comes back too: a change is a person's only when
// the tracker differs from the last reflection that went out, and none is
// waiting to go (that one wins: §6).
//
// From here the planner also takes its works: the ones in progress or in
// review without a block that stops it (workingIssues).

const CTX: EventContext = { source: 'ingest' };
const WORKING: WorkState[] = ['in_progress', 'in_review'];
// What a person can close outside: a work delegated and not started yet, too.
const OPEN: WorkState[] = ['ready', ...WORKING];

export const ingestScope = (repo: string) => `ingest:${repo}`;

// The issues the planner takes in a repo: their works are in progress or
// in review, without an open block other than the quota's or a missing
// responsible.
export async function workingIssues(db: Querier, repo: string): Promise<Set<string>> {
  return new Set((await workingWorks(db, repo)).map((w) => w.workId));
}

function tickWork(r: { workId: string; externalId: string; connectionId: string; workKey: string | null; title: string; url: string | null }): TickWork {
  return {
    workId: r.workId,
    number: numberOf(r.externalId),
    ref: { connectionId: r.connectionId, kind: 'work', id: r.externalId },
    key: r.workKey ?? r.externalId,
    title: r.title,
    url: r.url,
  };
}

// `blocked`: also the ones a block stops (a merge finishing one, #773).
export async function workingWorks(db: Querier, repo: string, opts: { blocked?: boolean } = {}): Promise<WorkingWork[]> {
  const rows = await trackerWorkRefs(db, repo)
    .select([
      'works.id as workId',
      'external_refs.external_id as externalId',
      'works.key as workKey',
      'external_refs.url',
      'external_refs.connection_id as connectionId',
      'works.title',
      'works.body',
      'works.origin',
      'works.options',
      'works.attempts',
    ])
    .where('works.state', 'in', WORKING)
    .$if(!opts.blocked, (query) =>
      query.where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('blocks')
              .select('blocks.id')
              .whereRef('blocks.entity_id', '=', 'works.id')
              .where('blocks.entity_type', '=', 'work')
              .where('blocks.resolved_at', 'is', null)
              .where('blocks.reason', 'not in', NON_STOPPING_BLOCK_REASONS),
          ),
        ),
      ),
    )
    .orderBy('works.id')
    .execute();

  return rows.map((r) => ({ ...r, ...tickWork(r) }));
}

// The issues delegated to ronin and not started yet (#503; from the
// dashboard in every mode since B5c): their works are ready, without a
// block that stops them. A spec's tracking issue is ready only for a moment,
// before the tick that made it starts it: never one of these.
export async function delegatedIssues(db: Querier, repo: string): Promise<TickWork[]> {
  const rows = await trackerWorkRefs(db, repo)
    .select(['works.title', 'works.key as workKey', 'external_refs.connection_id as connectionId', 'external_refs.url'])
    .where('works.state', '=', 'ready')
    .where('works.origin', '!=', 'spec')
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('blocks')
            .select('blocks.id')
            .whereRef('blocks.entity_id', '=', 'works.id')
            .where('blocks.entity_type', '=', 'work')
            .where('blocks.resolved_at', 'is', null)
            .where('blocks.reason', 'not in', NON_STOPPING_BLOCK_REASONS),
        ),
      ),
    )
    .orderBy('works.created_at')
    .execute();

  return rows.map((r) => tickWork({ ...r, workId: r.id, externalId: r.external_id }));
}

// The issues closed outside that wait for a PR of theirs.
export async function closedOutsideIssues(db: Querier, repo: string): Promise<TickWork[]> {
  const rows = await trackerWorkRefs(db, repo)
    .select(['works.title', 'works.key as workKey', 'external_refs.connection_id as connectionId', 'external_refs.url'])
    .innerJoin('blocks', (join) => join.onRef('blocks.entity_id', '=', 'works.id').on('blocks.entity_type', '=', 'work'))
    .where('blocks.reason', '=', BLOCK_CLOSED_OUTSIDE)
    .where('blocks.resolved_at', 'is', null)
    .execute();

  return rows.map((r) => tickWork({ ...r, workId: r.id, externalId: r.external_id }));
}

// The connections a repo's works come from, each with its cursor: the
// workspace's issues connection (#501, B6c: Linear's, once chosen), and the
// one of any work still open from before it changed. None before the import.
export async function issuesConnectionsOf(db: Querier, repo: string): Promise<string[]> {
  const workspace = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .select('workspaces.issues_connection_id')
    .where('projects.repo', '=', repo)
    .executeTakeFirst();
  // A work with its issue on the tracker doesn't keep the one it had before (#713).
  const open = await trackerWorkRefs(db, repo).select('external_refs.connection_id').distinct().where('works.state', 'not in', ['done', 'discarded']).execute();

  return [...new Set([...(workspace?.issues_connection_id ? [workspace.issues_connection_id] : []), ...open.map((r) => r.connection_id)])];
}

export interface IngestOptions {
  db: Db;
  repo: string;
  issues: IssuesIntegration;
  // Pages read per pass: a first read of a repo with years of issues goes on in the next ones.
  maxPages?: number;
}

export interface IngestSummary {
  read: number;
  applied: number;
}

export async function ingestTracker(opts: IngestOptions): Promise<IngestSummary> {
  const { db, repo, issues } = opts;
  const scope = ingestScope(repo);
  const saved = await db
    .selectFrom('sync_cursors')
    .select('cursor')
    .where('connection_id', '=', issues.connectionId)
    .where('scope', '=', scope)
    .executeTakeFirst();
  let cursor = saved?.cursor ?? null;
  const summary: IngestSummary = { read: 0, applied: 0 };

  for (let page = 0; page < (opts.maxPages ?? 5); page++) {
    const read = await issues.changedSince(cursor);
    for (const work of read.items) {
      summary.read++;
      if (await db.transaction().execute((trx) => apply(trx, repo, issues.connectionId, work))) summary.applied++;
    }

    const next = read.next;
    cursor = next;
    await db
      .insertInto('sync_cursors')
      .values({ connection_id: issues.connectionId, scope, cursor: next })
      .onConflict((oc) => oc.columns(['connection_id', 'scope']).doUpdateSet({ cursor: next, updated_at: new Date().toISOString() }))
      .execute();
    if (!read.hasMore) break;
  }

  return summary;
}

// One work as the tracker has it now, outside the cursor's read: the tick
// reads each work it takes, and one closed there gets its closed_outside
// block here even when the cursor went past the close (a product repo: an issue
// its PR's merge closed stayed in review, because the read of what changed
// never brought the close). Returns whether the model changed.
export async function applyTracked(db: Db, repo: string, ext: ExternalWork): Promise<boolean> {
  return db.transaction().execute((trx) => apply(trx, repo, ext.ref.connectionId, ext));
}

// Done or discarded, as it was closed; its block resolves. Returns whether it moved.
export async function finishClosedOutside(db: Db, repo: string, target: WorkTarget): Promise<boolean> {
  const { connectionId, externalId } = refOfTarget(repo, target);
  return db.transaction().execute(async (trx) => {
    let query = workRefs(trx, repo).select(['works.state', 'external_refs.connection_id']).where('external_refs.external_id', '=', externalId);
    if (connectionId) query = query.where('external_refs.connection_id', '=', connectionId);
    const work = await query.executeTakeFirst();
    if (!work) return false;

    const block = await trx
      .selectFrom('blocks')
      .select('unblock')
      .where('entity_type', '=', 'work')
      .where('entity_id', '=', work.id)
      .where('reason', '=', BLOCK_CLOSED_OUTSIDE)
      .where('resolved_at', 'is', null)
      .executeTakeFirst();
    // One that never started can't be done: closed before ronin took it, it's discarded.
    const to: WorkState = block?.unblock.closedReason === 'not_planned' || work.state === 'ready' ? 'discarded' : 'done';

    // A closed work isn't blocked: its other blocks go too, as when a person closes it from the dashboard.
    const open = await trx
      .selectFrom('blocks')
      .select('reason')
      .distinct()
      .where('entity_type', '=', 'work')
      .where('entity_id', '=', work.id)
      .where('resolved_at', 'is', null)
      .execute();
    for (const { reason } of open) await resolveBlock(trx, CTX, { type: 'work', id: work.id }, reason, { payload: { closedOutside: true } });
    const { moved } = await moveWork(trx, CTX, work.id, to, { payload: { closedOutside: true } });
    await reflectWork(trx, { id: work.id, connectionId: work.connection_id, externalId: work.external_id });

    return moved;
  });
}

// One work of the repo as the tracker has it now (one of another repo of
// the connection, or one the model doesn't have, is left alone). Returns
// whether the model changed.
async function apply(trx: Querier, repo: string, connectionId: string, ext: ExternalWork): Promise<boolean> {
  // By its id, or by its key: the import keeps a Linear issue by the key
  // people call it by (DEV-229), and Linear answers with its own id.
  const work = await workRefs(trx, repo)
    .select(['works.state', 'works.title', 'works.options'])
    .where('external_refs.connection_id', '=', connectionId)
    .where('external_refs.external_id', 'in', [...new Set([ext.ref.id, ext.key])])
    .executeTakeFirst();
  if (!work) return false;

  const kept = await keepPersonFields(trx, work, ext);

  const reflections = await trx
    .selectFrom('outbox')
    .select(['state', 'payload'])
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('operation', '=', 'issues.reflectState')
    .orderBy('id', 'desc')
    .execute();
  const blocks = await trx
    .selectFrom('blocks')
    .select('reason')
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', work.id)
    .where('resolved_at', 'is', null)
    .execute();
  const has = (reason: string) => blocks.some((b) => b.reason === reason);
  // Ronin's reflection goes out next: it wins, but not over a close. Closing
  // it is a person's decision ronin never reflects (B6d: a Linear issue
  // canceled while ronin's first reflection waited was opened again, and the
  // cursor had gone past the cancel).
  const closing = ext.status === 'closed' && OPEN.includes(work.state) && !has(BLOCK_CLOSED_OUTSIDE);
  if (ext.status === 'closed' && work.state === 'new') {
    const to: WorkState = ext.closedReason === 'not_planned' ? 'discarded' : 'done';
    log.info(`modelo: ${ext.ref.id}: se cerró afuera sin que ronin lo tomara; queda ${to === 'done' ? 'hecho' : 'descartado'}`);
    await moveWork(trx, CTX, work.id, to, { payload: { closedOutside: true } });

    return true;
  }
  if (!closing && reflections.some((r) => r.state === 'pending' || r.state === 'sending')) return kept;
  const sent = (reflections.find((r) => r.state === 'done')?.payload as { reflection?: WorkReflection } | undefined)?.reflection;
  const shown = sent?.blocked ?? has(BLOCK_LABELED);
  const on = { type: 'work' as const, id: work.id };
  const where = ext.ref.id;
  let changed = false;

  if (ext.status === 'open') {
    if (ext.blocked !== shown && ext.blocked && !has(BLOCK_LABELED)) {
      log.info(`modelo: ${where}: una persona le puso ronin:blocked, queda bloqueado`);
      await openBlock(trx, CTX, { on, reason: BLOCK_LABELED, detail: null, unblock: { source: 'tracker' } });
      changed = true;
    }
    if (ext.blocked !== shown && !ext.blocked && has(BLOCK_LABELED)) {
      log.info(`modelo: ${where}: una persona le sacó ronin:blocked, se destraba`);
      await resolveBlock(trx, CTX, on, BLOCK_LABELED, { payload: { source: 'tracker' } });
      changed = true;
    }
    if (has(BLOCK_CLOSED_OUTSIDE)) {
      log.info(`modelo: ${where}: se reabrió, sigue`);
      await resolveBlock(trx, CTX, on, BLOCK_CLOSED_OUTSIDE, { payload: { reopened: true } });
      changed = true;
    }
  } else if (closing) {
    log.info(`modelo: ${where}: se cerró afuera; termina cuando no le quede un pull request abierto`);
    await openBlock(trx, CTX, {
      on,
      reason: BLOCK_CLOSED_OUTSIDE,
      detail: 'El issue se cerró afuera mientras estaba en curso',
      unblock: { closedReason: ext.closedReason ?? 'completed' },
    });
    // What ronin was going to show of it would open it again.
    const dropped = await trx
      .deleteFrom('outbox')
      .where('entity_type', '=', 'work')
      .where('entity_id', '=', work.id)
      .where('operation', '=', 'issues.reflectState')
      .where('state', '=', 'pending')
      .executeTakeFirst();
    if (dropped.numDeletedRows > 0n) log.info(`modelo: ${where}: no sale lo que ronin iba a reflejar, porque se cerró`);
    changed = true;
  }

  if (changed) await reflectWork(trx, { id: work.id, connectionId, externalId: ext.ref.id });

  return changed || kept;
}

// What only a person changes in the tracker: the title, and whether its
// slices go stacked. Returns whether it changed.
async function keepPersonFields(trx: Querier, work: { id: string; title: string; options: unknown }, ext: ExternalWork): Promise<boolean> {
  const options = (work.options ?? {}) as Record<string, unknown>;
  const stacked = ext.stacked === undefined || ext.stacked === (options.stackPrs === true) ? null : ext.stacked;
  const title = ext.title && ext.title !== work.title ? ext.title : null;
  if (stacked === null && title === null) return false;

  const { stackPrs: _, ...rest } = options;
  await trx
    .updateTable('works')
    .set({
      ...(title !== null ? { title } : {}),
      ...(stacked !== null ? { options: JSON.stringify(stacked ? { ...rest, stackPrs: true } : rest) } : {}),
    })
    .where('id', '=', work.id)
    .execute();
  await recordEvent(trx, CTX, {
    entity: { type: 'work', id: work.id },
    kind: 'work.updated',
    payload: { ...(title !== null ? { title } : {}), ...(stacked !== null ? { stackPrs: stacked } : {}) },
  });
  log.info(
    `modelo: ${ext.ref.id}: una persona ${title !== null ? 'le cambió el título' : ''}${title !== null && stacked !== null ? ' y ' : ''}${stacked !== null ? (stacked ? 'pidió las slices apiladas' : 'quitó las slices apiladas') : ''}`,
  );

  return true;
}

function workRefs(db: Querier, repo: string) {
  return db
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'works.id').on('external_refs.entity_type', '=', 'work').on('external_refs.kind', '=', 'work'),
    )
    .select(['works.id', 'external_refs.external_id'])
    .where('projects.repo', '=', repo);
}

// The same, one issue per work: the one on its workspace's tracker (#713).
// A workspace that moved from GitHub Issues to Linear keeps the GitHub issue
// of its works, and reading it through a connection that no longer serves
// that repo's issues only failed, every tick. A work with no issue on the
// tracker, or a workspace that chose none yet, keeps the ones it has.
function trackerWorkRefs(db: Querier, repo: string) {
  return workRefs(db, repo)
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .where((eb) =>
      eb.or([
        eb('workspaces.issues_connection_id', 'is', null),
        eb('external_refs.connection_id', '=', eb.ref('workspaces.issues_connection_id')),
        eb.not(
          eb.exists(
            eb
              .selectFrom('external_refs as tracker')
              .select('tracker.id')
              .whereRef('tracker.entity_id', '=', 'works.id')
              .where('tracker.entity_type', '=', 'work')
              .where('tracker.kind', '=', 'work')
              .whereRef('tracker.connection_id', '=', 'workspaces.issues_connection_id'),
          ),
        ),
      ]),
    );
}

// The GitHub issue of a work of this repo (`owner/repo#n`). A tracker's own
// id (JIRA's `249363`, Linear's uuid) is not one: labeling it on GitHub 404s.
function numberOf(key: string): number | null {
  const match = GITHUB_KEY.exec(key);
  return match ? Number(match[2]) : null;
}

// The issue numbers of the repo's works in the model.
export async function modelIssueNumbers(db: Db, repo: string): Promise<number[]> {
  const rows = await db
    .selectFrom('external_refs')
    .select('external_id')
    .where('entity_type', '=', 'work')
    .where('kind', '=', 'work')
    .where('external_id', 'like', `${repo}#%`)
    .execute();

  return rows.map((r) => Number(r.external_id.slice(r.external_id.lastIndexOf('#') + 1)));
}

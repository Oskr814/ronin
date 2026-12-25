import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { recordEvent } from '@domains/model/work/events.js';
import type { EventContext, Querier } from '@domains/model/work/types.js';
import { isClosedWork } from '@domains/model/work/states.js';
import { moveChange } from '@domains/model/work/work.js';
import { refKey, refOfTarget } from './keys.js';
import type { WorkTarget, SlicePr, WorkRef } from './types.js';

// The rows the model's writes read and write of a work (writes.ts): the
// work by its issue, its changes by their PR, its tasks, and who a login is.

// Whether the work is already done or discarded: a person closed it
// (close) while a run was on it, and what the run writes after that of
// its state doesn't open it again.
export async function closedBy(trx: Querier, work: WorkRef, what: string): Promise<boolean> {
  const { state } = await trx.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirstOrThrow();
  if (!isClosedWork(state)) return false;

  log.info(`modelo: ${work.externalId} ya está cerrado (${state}); no anoto ${what}`);
  return true;
}

export async function lookupWork(db: Db, repo: string, target: WorkTarget): Promise<WorkRef | null> {
  let query = db
    .selectFrom('external_refs')
    .innerJoin('works', 'works.id', 'external_refs.entity_id')
    .select(['works.id', 'works.project_id', 'external_refs.connection_id', 'external_refs.external_id'])
    .where('external_refs.entity_type', '=', 'work')
    .where('external_refs.kind', '=', 'work');
  const { connectionId, externalId } = refOfTarget(repo, target);
  query = query.where('external_refs.external_id', '=', externalId);
  if (connectionId) query = query.where('external_refs.connection_id', '=', connectionId);
  const row = await query.executeTakeFirst();

  return row ? { id: row.id, projectId: row.project_id, connectionId: row.connection_id, externalId: row.external_id } : null;
}

export async function changeIdOf(trx: Querier, repo: string, pr: number): Promise<string | null> {
  const row = await trx
    .selectFrom('external_refs')
    .select('entity_id')
    .where('entity_type', '=', 'change')
    .where('kind', '=', 'change')
    .where('external_id', '=', refKey(repo, pr))
    .executeTakeFirst();

  return row?.entity_id ?? null;
}

// The code connection of the work's workspace; the work's own when its
// workspace has none (GitHub Issues and its code are one connection).
export async function codeConnection(db: Querier, work: WorkRef): Promise<string> {
  if (!work.projectId) return work.connectionId;

  const row = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .select('workspaces.code_connection_id')
    .where('projects.id', '=', work.projectId)
    .executeTakeFirst();

  return row?.code_connection_id ?? work.connectionId;
}

export async function createChange(trx: Querier, ctx: EventContext, repo: string, work: WorkRef, pr: SlicePr): Promise<string> {
  if (!work.projectId) throw new Error(`el trabajo ${work.id} no tiene proyecto`);

  const { id } = await trx
    .insertInto('changes')
    .values({
      project_id: work.projectId,
      work_id: work.id,
      branch: pr.branch,
      state: 'open',
      draft: pr.draft,
      head_sha: pr.headSha ?? null,
      title: pr.title ?? null,
      author: pr.author ?? null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await trx
    .insertInto('external_refs')
    .values({
      entity_type: 'change',
      entity_id: id,
      connection_id: await codeConnection(trx, work),
      kind: 'change',
      external_id: refKey(repo, pr.number),
      url: pr.url,
    })
    .execute();
  await recordEvent(trx, ctx, { entity: { type: 'change', id }, kind: 'change.created', payload: { work: work.id, pr: pr.number } });

  return id;
}

export async function refreshChange(trx: Querier, ctx: EventContext, changeId: string, pr: SlicePr): Promise<void> {
  const row = await trx.selectFrom('changes').select(['draft', 'head_sha', 'state', 'title', 'author']).where('id', '=', changeId).executeTakeFirstOrThrow();
  // Closed without merging and opened again (sliceClosed, #838).
  if (row.state === 'closed') await moveChange(trx, ctx, changeId, 'open', { payload: { reopened: true } });

  const head = pr.headSha ?? row.head_sha;
  const title = pr.title ?? row.title;
  const author = pr.author ?? row.author;
  if (title !== row.title || author !== row.author) await trx.updateTable('changes').set({ title, author }).where('id', '=', changeId).execute();
  if (row.draft === pr.draft && row.head_sha === head) return;

  await trx.updateTable('changes').set({ draft: pr.draft, head_sha: head, updated_at: new Date().toISOString() }).where('id', '=', changeId).execute();
  await recordEvent(trx, ctx, { entity: { type: 'change', id: changeId }, kind: 'change.updated', payload: { draft: pr.draft, head } });
}

// sliceClosed(): a PR closed without merging. One the model doesn't have, or already closed, does nothing.
export async function closeChange(trx: Querier, ctx: EventContext, repo: string, prNumber: number): Promise<void> {
  const changeId = await changeIdOf(trx, repo, prNumber);
  const row = changeId ? await trx.selectFrom('changes').select('state').where('id', '=', changeId).executeTakeFirst() : null;
  if (changeId && row?.state === 'open') await moveChange(trx, ctx, changeId, 'closed');
}

// `detail`: what a plan said of it (#1002); none for a direct issue's one task.
export async function createTask(
  trx: Querier,
  ctx: EventContext,
  work: WorkRef,
  position: number,
  title: string,
  detail: { body: string | null; dependsOn: number[]; covers?: string[] } = { body: null, dependsOn: [] },
): Promise<void> {
  const { id } = await trx
    .insertInto('tasks')
    .values({
      work_id: work.id,
      position,
      title,
      body: detail.body,
      depends_on: JSON.stringify(detail.dependsOn),
      covers: JSON.stringify(detail.covers ?? []),
      state: 'pending',
      change_id: null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await recordEvent(trx, ctx, { entity: { type: 'task', id }, kind: 'task.created', payload: { work: work.id, position, state: 'pending' } });
}

export async function taskAt(trx: Querier, repo: string, work: WorkRef, index: number) {
  const task = await trx
    .selectFrom('tasks')
    .select(['id', 'change_id', 'state'])
    .where('work_id', '=', work.id)
    .where('position', '=', index + 1)
    .executeTakeFirst();
  if (!task) log.info(`modelo: ${repo} trabajo ${work.id} no tiene la tarea ${index + 1}`);

  return task ?? null;
}

export async function userOf(trx: Querier, login: string): Promise<string | null> {
  const row = await trx
    .selectFrom('identity_accounts')
    .select('user_id')
    .where('integration', '=', 'github')
    .where((eb) => eb(eb.fn('lower', ['login']), '=', login.toLowerCase()))
    .executeTakeFirst();

  return row?.user_id ?? null;
}

// The work whose change a PR of the repo is (#501, B7c): a spec's, on any
// tracker. null when the model has no such change, or it's no work's.
export async function workOfChange(
  db: Db,
  repo: string,
  prNumber: number,
): Promise<{ workId: string; ref: ExternalRef; key: string; url: string | null } | null> {
  const row = await db
    .selectFrom('external_refs as c')
    .innerJoin('changes', 'changes.id', 'c.entity_id')
    .innerJoin('works', 'works.id', 'changes.work_id')
    .innerJoin('external_refs as w', (join) => join.onRef('w.entity_id', '=', 'works.id').on('w.entity_type', '=', 'work').on('w.kind', '=', 'work'))
    .select(['works.id', 'works.key', 'w.connection_id', 'w.external_id', 'w.url'])
    .where('c.entity_type', '=', 'change')
    .where('c.kind', '=', 'change')
    .where('c.external_id', '=', refKey(repo, prNumber))
    .executeTakeFirst();
  if (!row) return null;

  return { workId: row.id, ref: { connectionId: row.connection_id, kind: 'work', id: row.external_id }, key: row.key ?? row.external_id, url: row.url };
}

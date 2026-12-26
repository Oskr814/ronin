import type { Db } from '@platform/db/db.js';
import { changedFields, Recorder, type Trx } from '../recorder.js';

// A portal request kept in the model's `requests` (#839): by the hourly
// import (bootstrap.ts), and by the portal on each change it makes
// (keepPortalRequest), so what reads the model sees it as the portal does.
// Each row that changes writes its event, `request.imported` the first
// time and `request.state_changed` or `request.updated` after.

// What of a portal request's document goes to the model: everything but a
// dev's sealed token (devDecision.token, portal/dev-decision.ts).
export function requestData(data: Record<string, unknown>): Record<string, unknown> {
  const { devDecision, ...rest } = data;
  if (!devDecision || typeof devDecision !== 'object') return rest;

  const { token: _token, ...decision } = devDecision as Record<string, unknown>;

  return { ...rest, devDecision: decision };
}

// The portal's rows, with the name of whoever asked.
export const portalRows = (db: Db | Trx) =>
  db
    .selectFrom('portal_requests')
    .leftJoin('portal_users', 'portal_users.id', 'portal_requests.user_id')
    .select([
      'portal_requests.number',
      'portal_requests.user_id',
      'portal_requests.repo',
      'portal_requests.status',
      'portal_requests.data',
      'portal_requests.created_at',
      'portal_requests.updated_at',
      'portal_users.data as user_data',
    ]);

type PortalRow = Awaited<ReturnType<ReturnType<typeof portalRows>['executeTakeFirstOrThrow']>>;

// The model's request of this row, made or brought up to date. Its id.
export async function keepRequest(rec: Recorder, workspaceId: string, projectId: string, r: PortalRow): Promise<string> {
  const data = requestData((r.data ?? {}) as Record<string, unknown>);
  const userName = (r.user_data as { name?: unknown } | null)?.name;
  const want = {
    project_id: projectId,
    requester_id: r.user_id,
    requester_name: typeof userName === 'string' && userName ? userName : null,
    title: typeof data.title === 'string' && data.title ? data.title : `P-${r.number}`,
    state: r.status,
    data,
  };

  const have = await rec.trx
    .selectFrom('requests')
    .select(['id', 'project_id', 'requester_id', 'requester_name', 'title', 'state', 'data'])
    .where('legacy_portal_number', '=', r.number)
    .executeTakeFirst();

  if (!have) {
    const { id } = await rec.trx
      .insertInto('requests')
      .values({
        workspace_id: workspaceId,
        channel: 'portal',
        legacy_portal_number: r.number,
        ...want,
        data: JSON.stringify(data),
        created_at: new Date(r.created_at).toISOString(),
        updated_at: new Date(r.updated_at).toISOString(),
      })
      .onConflict((oc) => oc.doNothing())
      .returning('id')
      .executeTakeFirst()
      .then(async (made) => made ?? (await rec.trx.selectFrom('requests').select('id').where('legacy_portal_number', '=', r.number).executeTakeFirstOrThrow()));

    rec.count('requests', 'created');
    await rec.event('request', id, 'request.imported', { portal: r.number, state: r.status });

    return id;
  }

  const diff = changedFields(want, have);
  if (!diff) {
    rec.count('requests', 'unchanged');

    return have.id;
  }

  await rec.trx
    .updateTable('requests')
    .set({ ...want, data: JSON.stringify(data), updated_at: new Date(r.updated_at).toISOString() })
    .where('id', '=', have.id)
    .execute();

  rec.count('requests', 'updated');
  await rec.event('request', have.id, diff.expected.state !== undefined ? 'request.state_changed' : 'request.updated', {
    portal: r.number,
    fields: Object.keys(diff.expected),
    ...(diff.expected.state !== undefined ? { from: diff.found.state, to: want.state } : {}),
  });

  return have.id;
}

// P-n in the model as the portal has it now, once the portal changed it.
// A request of a repo that isn't a project yet waits for the import.
export async function keepPortalRequest(db: Db, n: number): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await portalRows(trx).where('portal_requests.number', '=', n).executeTakeFirst();
    // What's only a conversation isn't a request yet (#1467).
    if (!row || (row.data as { talk?: unknown } | null)?.talk) return;

    const project = await trx.selectFrom('projects').select(['id', 'workspace_id']).where('repo', '=', row.repo).executeTakeFirst();
    if (!project) return;

    // Two changes of the same request take turns: the second reads what the first left.
    await trx.selectFrom('portal_requests').select('number').where('number', '=', n).forUpdate().execute();
    await keepRequest(new Recorder(trx, 'portal'), project.workspace_id, project.id, row);
  });
}

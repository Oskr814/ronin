import { getDb, type Db } from '@platform/db/db.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { createTrackerWork } from '@domains/model/tracker-work.js';
export { otherTracker } from '@domains/model/tracker-work.js';
import { modelWrites } from '@domains/model/writes.js';
import type { ClosedAs } from '@domains/model/types.js';
import { refKey } from '@domains/model/keys.js';
import { requestData } from '@domains/model/bootstrap.js';
import { workItemId } from '@domains/items/works.js';
import type { PortalRequest, RequestWork } from './requests.js';

// A portal request's issue when the repo's issues are in another tracker
// (Linear; #501, B7d). With GitHub Issues the portal keeps doing it with
// GitHub (issue.ts, follow.ts): what a person of the team writes goes out
// with their token. Here it's a work of the model, created in the tracker
// with origin `request`, and everything goes through the model and the
// issues contract: delegating it once approved, following it, cancelling
// it, closing it from the team. What someone of the team asks for goes out
// as the connection, with a footer saying whose it was: there are no
// accounts per person until #617.

// The model's request of P-n: imported with the repo's issues
// (bootstrap.ts), or made here from the portal's document when the import
// hasn't brought it yet, so its work is tied to it from the start.
export async function modelRequestId(db: Db, n: number): Promise<string | null> {
  const have = await db.selectFrom('requests').select('id').where('legacy_portal_number', '=', n).executeTakeFirst();
  if (have) return have.id;

  const portal = await db
    .selectFrom('portal_requests')
    .leftJoin('portal_users', 'portal_users.id', 'portal_requests.user_id')
    .innerJoin('projects', 'projects.repo', 'portal_requests.repo')
    .select([
      'portal_requests.user_id',
      'portal_requests.status',
      'portal_requests.data',
      'portal_users.data as user_data',
      'projects.id as project_id',
      'projects.workspace_id',
    ])
    .where('portal_requests.number', '=', n)
    .executeTakeFirst();
  if (!portal) return null;

  const data = requestData((portal.data ?? {}) as Record<string, unknown>);
  const name = (portal.user_data as { name?: unknown } | null)?.name;
  const made = await db
    .insertInto('requests')
    .values({
      workspace_id: portal.workspace_id,
      project_id: portal.project_id,
      channel: 'portal',
      legacy_portal_number: n,
      requester_id: portal.user_id,
      requester_name: typeof name === 'string' && name ? name : null,
      title: typeof data.title === 'string' && data.title ? data.title : `P-${n}`,
      state: portal.status,
      data: JSON.stringify(data),
    })
    .onConflict((oc) => oc.doNothing())
    .returning('id')
    .executeTakeFirst();
  if (made) return made.id;

  // Another process made it meanwhile.
  return (await db.selectFrom('requests').select('id').where('legacy_portal_number', '=', n).executeTakeFirst())?.id ?? null;
}

// Its work in the tracker and in the model, once per request. Approved, it's
// delegated: the tick takes it like any work handed to ronin.
export async function createRequestWork(
  tracker: { db: Db },
  request: Pick<PortalRequest, 'number' | 'repo' | 'title'>,
  body: string,
  labels: string[],
  delegate: boolean,
): Promise<RequestWork> {
  const requestId = await modelRequestId(tracker.db, request.number);
  const { id, work } = await createTrackerWork(tracker.db, request.repo, { title: request.title, body, labels }, `portal:P-${request.number}`, {
    origin: 'request',
    requestId,
    options: { portal: request.number },
    by: null,
  });
  // Once: a worker that died after delegating it finds it already taken.
  const { state } = await tracker.db.selectFrom('works').select('state').where('id', '=', id).executeTakeFirstOrThrow();
  if (delegate && state === 'new') await modelWrites('portal').delegate(work.ref, null);

  return { id, key: work.key, url: work.url, ref: work.ref };
}

// What the tracker shows of it now.
export async function requestWorkIssue(work: RequestWork): Promise<ExternalWork> {
  const issues = await connectionRegistry().resolve(work.ref.connectionId, 'issues');
  return issues.get(work.ref);
}

// Whether someone of the team took it: assigned to someone in the tracker,
// or no longer new in the model (delegated, being worked).
export async function requestWorkTaken(work: RequestWork): Promise<boolean> {
  const db = getDb();
  const state = db ? (await db.selectFrom('works').select('state').where('id', '=', work.id).executeTakeFirst())?.state : undefined;
  if (state && state !== 'new') return true;

  return (await requestWorkIssue(work)).assignee !== null;
}

// A person of the team, in what the connection writes for them.
export const askedBy = (body: string, by: string | null) => (by ? `${body}\n\n_A pedido de @${by}._` : body);

// Closed in the model, which the tracker reflects, with a comment that says
// why first. `by`: who of the team asked for it; null for the person or ronin.
export async function closeRequestWork(work: RequestWork, as: ClosedAs, comment: string, by: string | null): Promise<void> {
  const writes = modelWrites('portal');
  await writes.comment(work.ref, askedBy(comment, by));
  await writes.close(work.ref, as, by);
}

// Its item in the tablero (`<workspace>/ENG-12`), to open it there with
// its actions; null once the work is gone from the model.
export async function requestWorkItem(db: Db, work: RequestWork): Promise<string | null> {
  const row = await db
    .selectFrom('works')
    .innerJoin('workspaces', 'workspaces.id', 'works.workspace_id')
    .select('workspaces.slug')
    .where('works.id', '=', work.id)
    .executeTakeFirst();

  return row ? workItemId(work.key, row.slug) : null;
}

export async function commentOnRequestWork(work: RequestWork, body: string): Promise<void> {
  await modelWrites('portal').comment(work.ref, body);
}

// The pull request ronin opened for it, as the model has it: the work's
// open or merged change, the first one.
export async function requestWorkChange(db: Db, work: RequestWork, repo: string): Promise<number | null> {
  const rows = await db
    .selectFrom('changes')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select('external_refs.external_id')
    .where('changes.work_id', '=', work.id)
    .where('changes.state', 'in', ['open', 'merged'])
    .orderBy('changes.created_at')
    .execute();
  const prefix = refKey(repo, 0).slice(0, -1);
  for (const { external_id } of rows) {
    if (external_id.startsWith(prefix)) return Number(external_id.slice(prefix.length));
  }
  return null;
}

// The PR of many requests' works at once (a big one's, which the request
// doesn't keep): each work's first open PR in its repo, as withTeamPr reads
// a GitHub issue's; with none open, its last merged one.
export async function requestWorkChanges(db: Db, works: Array<{ work: RequestWork; repo: string }>): Promise<Map<string, number>> {
  const found = new Map<string, number>();
  if (!works.length) return found;

  const rows = await db
    .selectFrom('changes')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'changes.id').on('external_refs.entity_type', '=', 'change').on('external_refs.kind', '=', 'change'),
    )
    .select(['changes.work_id', 'changes.state', 'external_refs.external_id'])
    .where(
      'changes.work_id',
      'in',
      works.map((w) => w.work.id),
    )
    .where('changes.state', 'in', ['open', 'merged'])
    .orderBy('changes.created_at')
    .execute();
  for (const { work, repo } of works) {
    const prefix = refKey(repo, 0).slice(0, -1);
    const own = rows.filter((r) => r.work_id === work.id && r.external_id.startsWith(prefix));
    const row = own.find((r) => r.state === 'open') ?? own.at(-1);
    if (row) found.set(work.id, Number(row.external_id.slice(prefix.length)));
  }

  return found;
}

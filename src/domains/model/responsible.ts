import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { enqueueWrite } from '@domains/model/outbox/outbox.js';
import type { WorkAssignment } from '@domains/model/outbox/types.js';
import type { Querier } from '@domains/model/work/types.js';
import type { Asker, WorkRef } from './types.js';
import { userOf } from './writes-rows.js';

// The person responsible for a work (#1371): who delegated it, or asked for
// its spec. The tracker shows them as its assignee, written by the
// workspace's connection: only their id there is needed, not a token of
// theirs. Which account that is, in this order: the one they chose for that
// tracker (Ajustes → Perfil), the one they connected, and in an
// installation of one person, the connection's own. Never the connection's
// just for being whose token it is.

type Actor = IssuesIntegration['actor'] | null;

// The trackers whose connection writes as a person: there the assignee is
// the responsible. On GitHub Issues it's ronin's own account, as before.
export const PERSON_TRACKERS = ['linear', 'jira'] as const;
export type PersonTracker = (typeof PERSON_TRACKERS)[number];

const isPersonTracker = (integration: string): integration is PersonTracker => (PERSON_TRACKERS as readonly string[]).includes(integration);

export function assignmentOf(options: unknown): WorkAssignment | null {
  return (options as { assignment?: WorkAssignment } | null)?.assignment ?? null;
}

// By their username in ronin; by their GitHub account when that's how
// they're known (who approved a pull request there).
export async function userOfAsker(trx: Querier, asker: Asker): Promise<string | null> {
  if ('github' in asker) return userOf(trx, asker.github);

  const row = await trx
    .selectFrom('users')
    .select('id')
    .where(sql<string>`lower(login)`, '=', asker.login.toLowerCase())
    .executeTakeFirst();

  return row?.id ?? userOf(trx, asker.login);
}

async function trackerOf(trx: Querier, work: WorkRef): Promise<{ integration: string; site: string; keys: string[] }> {
  const connection = await trx.selectFrom('connections').select(['integration', 'config']).where('id', '=', work.connectionId).executeTakeFirstOrThrow();
  const place = await trx
    .selectFrom('works')
    .innerJoin('workspaces', 'workspaces.id', 'works.workspace_id')
    .leftJoin('projects', 'projects.id', 'works.project_id')
    .select(['workspaces.slug', 'projects.repo'])
    .where('works.id', '=', work.id)
    .executeTakeFirstOrThrow();

  return {
    integration: connection.integration,
    site: typeof connection.config.site === 'string' ? connection.config.site : '',
    // What they chose is kept by workspace; before #713, by repo.
    keys: [place.slug, ...(place.repo ? [place.repo] : [])],
  };
}

async function identityIn(trx: Querier, tracker: { integration: PersonTracker; site: string; keys: string[] }, userId: string): Promise<IdentityRef | null> {
  const user = await trx.selectFrom('users').select(['linear', 'jira']).where('id', '=', userId).executeTakeFirst();
  const choices = user?.[tracker.integration] ?? {};
  const chosen = tracker.keys.map((key) => choices[key]).find(Boolean);
  if (chosen) return { id: chosen.id, login: chosen.name };

  const connected = await trx
    .selectFrom('person_accounts')
    .select(['account_id', 'account_login'])
    .where('user_id', '=', userId)
    .where('integration', '=', tracker.integration)
    .where('site', '=', tracker.site)
    .executeTakeFirst();

  return connected ? { id: connected.account_id, ...(connected.account_login ? { login: connected.account_login } : {}) } : null;
}

async function setAssignment(trx: Querier, workId: string, assignment: WorkAssignment): Promise<void> {
  await trx
    .updateTable('works')
    .set({ options: sql<string>`options || ${JSON.stringify({ assignment })}::jsonb` })
    .where('id', '=', workId)
    .execute();
}

// After the last write of the work: noted twice at once, it goes once.
async function nextKey(trx: Querier, workId: string, what: string): Promise<string> {
  const last = await trx
    .selectFrom('outbox')
    .select('id')
    .where('entity_type', '=', 'work')
    .where('entity_id', '=', workId)
    .orderBy('id', 'desc')
    .executeTakeFirst();

  return `${what}:${workId}:after-${last?.id ?? 0}`;
}

const refOf = (work: WorkRef): ExternalRef => ({ connectionId: work.connectionId, kind: 'work', id: work.externalId });

// Asks the tracker to show `who`, or says nobody knows who they are there
// (null): then the issue keeps the assignee it has, if it has one, and
// otherwise the dashboard says it's unassigned.
async function enqueueResponsible(trx: Querier, work: WorkRef, who: IdentityRef | null, userId: string | null): Promise<void> {
  const row = await trx.selectFrom('works').select('options').where('id', '=', work.id).executeTakeFirstOrThrow();
  const placed = assignmentOf(row.options)?.placed;
  const key = await nextKey(trx, work.id, 'responsible');

  await setAssignment(trx, work.id, { state: 'asked', ...(who ? { who } : {}), ...(placed ? { placed } : {}) });
  await enqueueWrite(trx, {
    connectionId: work.connectionId,
    operation: 'issues.assignResponsible',
    payload: { ref: refOf(work), who },
    key,
    onBehalfOf: userId,
    concerns: { type: 'work', id: work.id },
  });
}

// In the model only. Nobody, or someone ronin doesn't know: as it was.
export async function setResponsible(trx: Querier, work: WorkRef, asker: Asker | null): Promise<string | null> {
  const userId = asker ? await userOfAsker(trx, asker) : null;
  if (userId) await trx.updateTable('works').set({ responsible_user_id: userId }).where('id', '=', work.id).execute();

  return userId;
}

export async function clearResponsible(trx: Querier, work: WorkRef): Promise<void> {
  await trx.updateTable('works').set({ responsible_user_id: null }).where('id', '=', work.id).execute();
}

// `asker` is the work's responsible from now on, and its assignee in the
// tracker. Nobody asked (what ronin delegates to itself): nothing changes.
export async function assignResponsible(trx: Querier, work: WorkRef, asker: Asker | null, opts: { actor: Actor; onePerson: boolean }): Promise<void> {
  if (!asker) return;

  const userId = await setResponsible(trx, work, asker);
  const { integration, ...where } = await trackerOf(trx, work);
  if (!isPersonTracker(integration)) return;

  const own = opts.onePerson ? (opts.actor?.identity ?? null) : null;
  const who = (userId ? await identityIn(trx, { integration, ...where }, userId) : null) ?? own;
  await enqueueResponsible(trx, work, who, userId);
}

// A spec stopped on an issue nobody delegated: no responsible, and out of
// the tracker the assignee ronin put, if it's still there.
export async function releaseResponsible(trx: Querier, work: WorkRef): Promise<void> {
  await clearResponsible(trx, work);

  const { integration } = await trackerOf(trx, work);
  if (!isPersonTracker(integration)) return;

  await enqueueWrite(trx, {
    connectionId: work.connectionId,
    operation: 'issues.releaseResponsible',
    payload: { ref: refOf(work) },
    key: await nextKey(trx, work.id, 'release'),
    onBehalfOf: null,
    concerns: { type: 'work', id: work.id },
  });
}

// Someone just said who they are in a workspace's tracker: their open works
// that were waiting for it get their assignee, and so do their parts' issues.
// Returns how many works.
export async function assignWaiting(db: Db, login: string, tracker: PersonTracker, workspace: string): Promise<number> {
  return db.transaction().execute(async (trx) => {
    const userId = await userOfAsker(trx, { login });
    if (!userId) return 0;

    const rows = await trx
      .selectFrom('works')
      .innerJoin('workspaces', 'workspaces.id', 'works.workspace_id')
      .innerJoin('external_refs as ref', (join) => join.onRef('ref.entity_id', '=', 'works.id').on('ref.entity_type', '=', 'work').on('ref.kind', '=', 'work'))
      .innerJoin('connections', 'connections.id', 'ref.connection_id')
      .select(['works.id', 'works.project_id', 'ref.connection_id', 'ref.external_id'])
      .where('works.responsible_user_id', '=', userId)
      .where('works.state', 'not in', ['done', 'discarded'])
      .where('workspaces.slug', '=', workspace)
      .where('connections.integration', '=', tracker)
      .where(sql<boolean>`works.options->'assignment'->>'state' in ('asked', 'unknown', 'rejected')`)
      .execute();

    let assigned = 0;
    for (const row of rows) {
      const work: WorkRef = { id: row.id, projectId: row.project_id, connectionId: row.connection_id, externalId: row.external_id };
      const { integration: _integration, ...where } = await trackerOf(trx, work);
      const who = await identityIn(trx, { integration: tracker, ...where }, userId);
      if (!who) continue;

      await enqueueResponsible(trx, work, who, userId);
      await assignParts(trx, work, who, userId);
      assigned += 1;
    }

    return assigned;
  });
}

async function assignParts(trx: Querier, work: WorkRef, who: IdentityRef, userId: string): Promise<void> {
  const parts = await trx
    .selectFrom('external_refs')
    .innerJoin('tasks', 'tasks.id', 'external_refs.entity_id')
    .select(['external_refs.external_id', 'tasks.id'])
    .where('external_refs.entity_type', '=', 'task')
    .where('external_refs.kind', '=', 'work')
    .where('external_refs.connection_id', '=', work.connectionId)
    .where('tasks.work_id', '=', work.id)
    .where('tasks.state', 'not in', ['merged', 'discarded'])
    .orderBy('tasks.position')
    .execute();

  for (const part of parts) {
    await enqueueWrite(trx, {
      connectionId: work.connectionId,
      operation: 'issues.assignResponsible',
      payload: { ref: { ...refOf(work), id: part.external_id }, who, part: true },
      key: await nextKey(trx, work.id, `responsible-part:${part.id}`),
      onBehalfOf: userId,
      concerns: { type: 'work', id: work.id },
    });
  }
}

import { sql } from 'kysely';
import { getDb, type Db } from '@platform/db/db.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { WorkOrigin } from '@platform/db/schema.js';
import type { IdempotencyKey } from '@platform/integrations/contract/common.js';
import type { ExternalWork, IssuesIntegration, NewWork } from '@platform/integrations/contract/issues.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { recordEvent } from '@domains/model/work/events.js';
import type { Asker } from './types.js';

// Where a work came from, as the model keeps it: a request's has its
// request (works_request), and the options are the work's (the tick reads them).
export interface WorkOriginOptions {
  origin?: WorkOrigin;
  requestId?: string | null;
  options?: Record<string, unknown>;
  // An issue already closed in its tracker, imported as it ended (#1292).
  state?: 'new' | 'done' | 'discarded';
}

// A work for an issue of another tracker (#501, B6d): the dashboard
// delegates one of a Linear team's issues, choosing its repo, and the work
// is made right there, without a mirror on GitHub. Its key, title and
// description are the tracker's; its issue's ref ties it to it. The import
// never brings these: it reads GitHub.
//
// Returns the work's id. An issue the model already has keeps its work
// (and its repo). Without `from`, it's a work someone assigned.
export async function adoptTrackerWork(
  db: Db,
  repo: string,
  ext: ExternalWork,
  by: string | null,
  from: WorkOriginOptions & { event?: string } = {},
): Promise<{ id: string; created: boolean }> {
  return db.transaction().execute(async (trx) => {
    const existing = await trx
      .selectFrom('external_refs')
      .select('entity_id')
      .where('entity_type', '=', 'work')
      .where('kind', '=', 'work')
      .where('connection_id', '=', ext.ref.connectionId)
      .where('external_id', '=', ext.ref.id)
      .executeTakeFirst();
    if (existing) return { id: existing.entity_id, created: false };

    const project = await trx
      .selectFrom('projects')
      .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
      .select(['projects.id', 'projects.workspace_id', 'workspaces.default_agent_connection_id'])
      .where('projects.repo', '=', repo)
      .executeTakeFirst();
    if (!project) throw new Error(`${repo} no está en ningún workspace: se suma en Ajustes → Workspaces`);

    const { id } = await trx
      .insertInto('works')
      .values({
        workspace_id: project.workspace_id,
        project_id: project.id,
        agent_connection_id: project.default_agent_connection_id,
        key: ext.key,
        title: ext.title,
        body: ext.body,
        origin: from.origin ?? 'assigned',
        request_id: from.requestId ?? null,
        state: from.state ?? 'new',
        ...(from.state && from.state !== 'new' ? { closed_at: ext.updatedAt } : {}),
        options: JSON.stringify(from.options ?? {}),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: id, connection_id: ext.ref.connectionId, kind: 'work', external_id: ext.ref.id, url: ext.url })
      .execute();
    await recordEvent(
      trx,
      { source: 'dashboard', connectionId: ext.ref.connectionId },
      {
        entity: { type: 'work', id },
        kind: from.event ?? 'work.adopted',
        payload: { ref: ext.key, repo, by, ...(from.origin ? { origin: from.origin } : {}) },
      },
    );

    return { id, created: true };
  });
}

// A work ronin creates (#501, B7): a request from the portal, an
// exploration's finding, what a meeting or a spec asks for. It's created in
// the tracker of `repo`'s workspace, whichever it is (GitHub Issues,
// Linear), once per `key`, and made in the model right there, with its
// origin: it doesn't wait for an import, which only reads GitHub. Delegating
// it is the caller's (ModelWrites.delegate).
export async function createTrackerWork(
  db: Db,
  repo: string,
  input: Omit<NewWork, 'project'>,
  key: IdempotencyKey,
  from: WorkOriginOptions & { by: string | null },
): Promise<{ id: string; work: ExternalWork; created: boolean }> {
  const row = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .select('workspaces.issues_connection_id')
    .where('projects.repo', '=', repo)
    .executeTakeFirst();
  if (!row) throw new Error(`${repo} no está en ningún workspace: se suma en Ajustes → Workspaces`);
  if (!row.issues_connection_id) throw new Error(`el workspace de ${repo} no tiene una integración de issues`);

  const issues = await connectionRegistry().resolve(row.issues_connection_id, 'issues');
  const work = await issues.create({ ...input, project: { repo } }, key);
  const { id, created } = await adoptTrackerWork(db, repo, work, from.by, { ...from, event: 'work.created' });

  return { id, work, created };
}

// The work of one of the repo's GitHub issues, made in the model if it
// isn't there yet (#501, B7b): a /spec asked on an issue that nobody
// delegated, whose spec PR is the work's change. Only when the workspace's
// issues are GitHub Issues: with another tracker, a GitHub issue isn't one
// of its works. Returns whether the model has it.
export async function adoptRepoIssue(db: Db, repo: string, number: number, from: WorkOriginOptions & { by: string | null }): Promise<boolean> {
  const row = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .innerJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .select(['connections.id', 'connections.integration'])
    .where('projects.repo', '=', repo)
    .executeTakeFirst();
  if (!row || row.integration !== 'github') return false;

  const issues = await connectionRegistry().resolve(row.id, 'issues');
  const work = await issues.get({ connectionId: row.id, kind: 'work', id: `${repo}#${number}` });
  await adoptTrackerWork(db, repo, work, from.by, from);

  return true;
}

// The tracker of a repo's workspace, whichever it is (GitHub Issues,
// Linear), or null when the repo has no workspace with one.
export interface RepoTracker {
  db: Db;
  connectionId: string;
  integration: string;
  issues: IssuesIntegration;
}

async function trackerRow(db: Db, repo: string): Promise<{ id: string; integration: string } | undefined> {
  return db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .innerJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .select(['connections.id', 'connections.integration'])
    .where(sql<string>`lower(projects.repo)`, '=', repo.toLowerCase())
    .where('connections.disabled_at', 'is', null)
    .executeTakeFirst();
}

export async function repoTracker(repo: string): Promise<RepoTracker | null> {
  const db = getDb();
  const row = await trackerRow(db, repo);
  if (!row) return null;

  return { db, connectionId: row.id, integration: row.integration, issues: await connectionRegistry().resolve(row.id, 'issues') };
}

// The tracker of a repo's workspace when it isn't GitHub Issues, or null
// (GitHub Issues, no workspace): the explorations, the meetings and the
// rest go on by the repo's numbered issues (#501, B7d, B7e). Null too with
// its connection missing or disabled: there numberedIssues says so.
export async function otherTracker(repo: string): Promise<RepoTracker | null> {
  const db = getDb();
  const row = await trackerRow(db, repo);
  if (!row || row.integration === 'github') return null;

  return { db, connectionId: row.id, integration: row.integration, issues: await connectionRegistry().resolve(row.id, 'issues') };
}

// A work of a repo's tracker by the key people call it (ENG-12): its id in
// the model and its issue's ref. Null when the model doesn't have it.
export async function workByKey(db: Db, repo: string, key: string): Promise<{ id: string; ref: ExternalRef; url: string | null } | null> {
  const row = await db
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('external_refs', (join) =>
      join.onRef('external_refs.entity_id', '=', 'works.id').on('external_refs.entity_type', '=', 'work').on('external_refs.kind', '=', 'work'),
    )
    .select(['works.id', 'external_refs.connection_id', 'external_refs.external_id', 'external_refs.url'])
    .where('projects.repo', '=', repo)
    .where('works.key', '=', key)
    .executeTakeFirst();
  if (!row) return null;

  return { id: row.id, ref: { connectionId: row.connection_id, kind: 'work', id: row.external_id }, url: row.url };
}

// One of the repo's GitHub issues handed to ronin when ronin can't be
// assigned it (its GitHub App, #610): its work, made in the model if it
// isn't there, delegated, which is how the tick takes it
// (discoverDelegatedIssues). Inside withActiveRepo. False when the model
// can't have it (issues in another tracker).
export async function delegateRepoIssue(repo: string, number: number, from: WorkOriginOptions & { by: string | null; asker?: Asker }): Promise<boolean> {
  const db = getDb();
  if (!(await adoptRepoIssue(db, repo, number, from))) return false;
  // Once: one delegated before, or being worked, stays as it is.
  const work = await db
    .selectFrom('works')
    .innerJoin('external_refs', 'external_refs.entity_id', 'works.id')
    .select('works.state')
    .where('external_refs.entity_type', '=', 'work')
    .where('external_refs.kind', '=', 'work')
    .where('external_refs.external_id', '=', `${repo}#${number}`)
    .executeTakeFirst();
  if (work?.state !== 'new') return true;
  const { modelWrites } = await import('./writes.js');
  await modelWrites('github-app').delegate(number, from.by, from.asker ? { asker: from.asker } : {});
  return true;
}

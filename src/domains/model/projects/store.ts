import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import type { ExternalProject, ProjectChild, ProjectKind } from '@platform/integrations/contract/projects.js';
import { linkChildren } from './links.js';

// The projects ronin knows (#954, tracker_projects): an epic, a Linear
// project, a milestone or a parent issue, as its tracker last gave it. One
// is known once someone found it, followed it, or delegated one of its
// issues; it's shown in `repo`, the one it was known in first.

export interface StoredProject {
  id: string;
  workspaceId: string;
  connectionId: string;
  externalId: string;
  kind: ProjectKind;
  key: string | null;
  title: string;
  body: string;
  url: string;
  stateName: string;
  open: boolean;
  repo: string;
  children: ProjectChild[];
  readAt: Date;
  // Something changed since.
  stale: boolean;
}

// Its id in the dashboard and in Siguiendo: `project:12`.
export const projectItemId = (id: string | number) => `project:${id}`;
export const projectIdOf = (item: string): string | null => /^project:(\d+)$/.exec(item)?.[1] ?? null;

type Row = {
  id: string;
  workspace_id: string;
  connection_id: string;
  external_id: string;
  kind: string;
  key: string | null;
  title: string;
  body: string;
  url: string;
  state_name: string;
  open: boolean;
  repo: string;
  children: unknown[];
  read_at: Date;
  stale: boolean;
};

const stored = (r: Row): StoredProject => ({
  id: String(r.id),
  workspaceId: String(r.workspace_id),
  connectionId: String(r.connection_id),
  externalId: r.external_id,
  kind: r.kind as ProjectKind,
  key: r.key,
  title: r.title,
  body: r.body,
  url: r.url,
  stateName: r.state_name,
  open: r.open,
  repo: r.repo,
  children: r.children as ProjectChild[],
  readAt: new Date(r.read_at),
  stale: r.stale,
});

// As the tracker gives it now, with the works and parts that are in it
// (links.ts). One known already keeps its repo.
export async function saveProject(db: Db, where: { workspaceId: string; repo: string }, project: ExternalProject): Promise<StoredProject> {
  const values = {
    kind: project.kind,
    key: project.key,
    title: project.title,
    body: project.body,
    url: project.url,
    state_name: project.stateName,
    open: project.open,
    children: JSON.stringify(project.children),
    read_at: new Date().toISOString(),
    stale: false,
  };
  const row = await db
    .insertInto('tracker_projects')
    .values({ workspace_id: where.workspaceId, connection_id: project.ref.connectionId, external_id: project.ref.id, repo: where.repo, ...values })
    .onConflict((oc) => oc.columns(['connection_id', 'external_id']).doUpdateSet(values))
    .returningAll()
    .executeTakeFirstOrThrow();
  const saved = stored(row);
  await linkChildren(db, saved);

  return saved;
}

export async function projectById(db: Db, id: string): Promise<StoredProject | null> {
  if (!/^\d+$/.test(id)) return null;
  const row = await db.selectFrom('tracker_projects').selectAll().where('id', '=', id).executeTakeFirst();

  return row ? stored(row) : null;
}

export async function projectByRef(db: Db, connectionId: string, externalId: string): Promise<StoredProject | null> {
  const row = await db
    .selectFrom('tracker_projects')
    .selectAll()
    .where('connection_id', '=', connectionId)
    .where('external_id', '=', externalId)
    .executeTakeFirst();

  return row ? stored(row) : null;
}

export async function forgetProject(db: Db, id: string): Promise<void> {
  await db.deleteFrom('tracker_projects').where('id', '=', id).execute();
}

// Something changed in its repository or in its tracker (#1293): its page
// reads it again when it's opened. All of them: an issue just added to one
// isn't among the children it was read with.
export async function staleProjects(db: Db, of: { repo: string } | { connectionId: string }): Promise<void> {
  const update = db.updateTable('tracker_projects').set({ stale: true }).where('stale', '=', false);
  await ('repo' in of ? update.where('repo', '=', of.repo) : update.where('connection_id', '=', of.connectionId)).execute();
}

// Its page was opened: it's read on the ticks of the day that follows.
export async function touchOpened(db: Db, id: string): Promise<void> {
  await db.updateTable('tracker_projects').set({ opened_at: new Date().toISOString() }).where('id', '=', id).execute();
}

// One of its issues is a work of ronin's.
const hasRoninWork = sql<boolean>`exists (
  select 1 from external_refs er
  where er.entity_type = 'work' and er.kind = 'work' and er.connection_id = tracker_projects.connection_id
    and er.external_id in (select c->'ref'->>'id' from jsonb_array_elements(tracker_projects.children) c))`;
const followedBy = (login: string) => sql<boolean>`exists (
  select 1 from follows f where f.login = ${login} and f.item = 'project:' || tracker_projects.id::text)`;
const followedByAnyone = sql<boolean>`exists (select 1 from follows f where f.item = 'project:' || tracker_projects.id::text)`;

// What the sidebar shows to `login` in `repos`: what they follow, and an
// open one with an issue delegated to ronin. The oldest known first.
export async function listedProjects(db: Db, repos: string[], login: string): Promise<Array<StoredProject & { followed: boolean }>> {
  if (!repos.length) return [];
  const rows = await db
    .selectFrom('tracker_projects')
    .selectAll()
    .select(followedBy(login).as('followed'))
    .where('repo', 'in', repos)
    .where((eb) => eb.or([followedBy(login), eb.and([eb('open', '=', true), hasRoninWork])]))
    .orderBy('id')
    .execute();

  return rows.map((r) => ({ ...stored(r), followed: Boolean(r.followed) }));
}

// What a tick reads again in `repo`: what anyone follows, an open one with
// an issue of ronin's, and one whose page was opened in the last day.
export async function projectsToRead(db: Db, repo: string): Promise<StoredProject[]> {
  const rows = await db
    .selectFrom('tracker_projects')
    .selectAll()
    .where('repo', '=', repo)
    .where((eb) => eb.or([followedByAnyone, eb.and([eb('open', '=', true), hasRoninWork]), eb('opened_at', '>', sql<Date>`now() - interval '1 day'`)]))
    .orderBy('read_at')
    .execute();

  return rows.map(stored);
}

// The works of `repo` still going whose project ronin didn't ask for in
// the last day (or never), with their issue: up to `limit`.
export async function worksToCheck(db: Db, repo: string, limit: number): Promise<Array<{ workId: string; connectionId: string; externalId: string }>> {
  const rows = await db
    .selectFrom('works')
    .innerJoin('projects', 'projects.id', 'works.project_id')
    .innerJoin('workspaces', 'workspaces.id', 'works.workspace_id')
    .innerJoin('external_refs as ref', (join) =>
      join
        .onRef('ref.entity_id', '=', 'works.id')
        .on('ref.entity_type', '=', 'work')
        .on('ref.kind', '=', 'work')
        .onRef('ref.connection_id', '=', 'workspaces.issues_connection_id'),
    )
    .leftJoin('work_project_checks as checked', 'checked.work_id', 'works.id')
    .select(['works.id as workId', 'ref.connection_id as connectionId', 'ref.external_id as externalId'])
    .where('projects.repo', '=', repo)
    .where('works.state', 'not in', ['done', 'discarded'])
    .where((eb) => eb.or([eb('checked.checked_at', 'is', null), eb('checked.checked_at', '<', sql<Date>`now() - interval '1 day'`)]))
    .orderBy('works.created_at', 'desc')
    .limit(limit)
    .execute();

  return rows.map((r) => ({ workId: String(r.workId), connectionId: String(r.connectionId), externalId: r.externalId }));
}

export async function markChecked(db: Db, workId: string): Promise<void> {
  await db
    .insertInto('work_project_checks')
    .values({ work_id: workId })
    .onConflict((oc) => oc.column('work_id').doUpdateSet({ checked_at: new Date().toISOString() }))
    .execute();
}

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
  // ronin made it (#1352), and finished it in its model (complete.ts).
  madeByRonin: boolean;
  completed: boolean;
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
  made_by_ronin: boolean;
  completed: boolean;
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
  madeByRonin: r.made_by_ronin,
  completed: r.completed,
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
    partial: project.partial ?? false,
    made_by_ronin: project.madeByRonin ?? false,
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
// Open in its tracker, or completed by ronin: with something pending again,
// it goes on in ronin's model though its tracker says it's completed.
const goingOn = sql<boolean>`(tracker_projects.open or tracker_projects.completed_at is not null)`;
// Something of it isn't finished (#1352): an open issue (or issues that
// weren't read), an open pull request, or a run going. A run left without
// its end, because its process died, doesn't hold it for more than a day.
const pending = sql<boolean>`(
  tracker_projects.partial
  or exists (select 1 from jsonb_array_elements(tracker_projects.children) c
    where c->>'open' = 'true' or exists (select 1 from jsonb_array_elements(c->'changes') ch where ch->>'state' in ('open', 'draft')))
  or exists (select 1 from works w join changes ch on ch.work_id = w.id where w.tracker_project_id = tracker_projects.id and ch.state = 'open')
  or exists (select 1 from tasks t join changes ch on ch.id = t.change_id where t.tracker_project_id = tracker_projects.id and ch.state = 'open')
  or exists (select 1 from runs r
    where r.work_id in (
      select w.id from works w where w.tracker_project_id = tracker_projects.id
      union select t.work_id from tasks t where t.tracker_project_id = tracker_projects.id)
    and r.ended_at is null and r.started_at > now() - interval '1 day'))`;
// One without issues hasn't started: it isn't finished.
const empty = sql<boolean>`jsonb_array_length(tracker_projects.children) = 0`;
const readLongAgo = sql<boolean>`tracker_projects.read_at < now() - interval '1 hour'`;
const followedByAnyone = sql<boolean>`exists (select 1 from follows f where f.item = 'project:' || tracker_projects.id::text)`;

// What the sidebar shows to `login` in `repos`: what they follow, and the
// ones going on with an issue delegated to ronin. One finished (#1352) is
// only among what they follow. The oldest known first.
export async function listedProjects(db: Db, repos: string[], login: string): Promise<Array<StoredProject & { followed: boolean; finished: boolean }>> {
  if (!repos.length) return [];
  const rows = await db
    .selectFrom('tracker_projects')
    .selectAll()
    .select([followedBy(login).as('followed'), sql<boolean>`not (${goingOn} and (${pending} or ${empty}))`.as('finished')])
    .where('repo', 'in', repos)
    .where((eb) => eb.or([followedBy(login), eb.and([goingOn, hasRoninWork, pending])]))
    .orderBy('id')
    .execute();

  return rows.map((r) => ({ ...stored(r), followed: Boolean(r.followed), finished: Boolean(r.finished) }));
}

// The closed issues of the finished projects of `repos`, by their key and
// workspace: they aren't rows of the sidebar, even while ronin's work of one
// takes a while to end. The project's own issue too, once closed (an epic, a
// parent issue): it can be the one of a spec.
export async function finishedIssues(db: Db, repos: string[]): Promise<Array<{ key: string; workspace: string }>> {
  if (!repos.length) return [];
  const { rows } = await sql<{ key: string; workspace: string }>`
    select closed.key, workspaces.slug as workspace
    from tracker_projects
    join workspaces on workspaces.id = tracker_projects.workspace_id
    cross join lateral (
      select c->>'key' as key from jsonb_array_elements(tracker_projects.children) c where c->>'open' = 'false'
      union select tracker_projects.key where tracker_projects.key is not null and not tracker_projects.open) closed
    where tracker_projects.repo = any(${repos}::text[]) and not ${empty} and not ${pending}`.execute(db);

  return rows;
}

// The ones ronin made whose state in the model isn't what their issues say
// now: finished and not completed yet, or completed and with something
// pending again.
export async function projectsToSettle(db: Db, repo: string): Promise<Array<StoredProject & { pending: boolean }>> {
  const rows = await db
    .selectFrom('tracker_projects')
    .selectAll()
    .select(pending.as('pending'))
    .where('repo', '=', repo)
    .where('made_by_ronin', '=', true)
    .where(sql<boolean>`completed = ${pending}`)
    .orderBy('id')
    .execute();

  return rows.map((r) => ({ ...stored(r), pending: Boolean(r.pending) }));
}

export async function setCompleted(db: Db, id: string, completed: boolean): Promise<void> {
  await db
    .updateTable('tracker_projects')
    .set({ completed, ...(completed ? { completed_at: new Date().toISOString() } : {}) })
    .where('id', '=', id)
    .execute();
}

// What a tick reads again in `repo`: what anyone follows, one going on with
// an issue of ronin's, and one whose page was opened in the last day. A
// finished one goes on being read, for when it has something again: once
// something changed in its tracker, or every hour.
export async function projectsToRead(db: Db, repo: string): Promise<StoredProject[]> {
  const rows = await db
    .selectFrom('tracker_projects')
    .selectAll()
    .where('repo', '=', repo)
    .where((eb) =>
      eb.or([
        followedByAnyone,
        eb.and([goingOn, hasRoninWork, eb.or([pending, eb('stale', '=', true), readLongAgo])]),
        eb('opened_at', '>', sql<Date>`now() - interval '1 day'`),
      ]),
    )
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

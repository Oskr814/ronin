import type { Db } from '@platform/db/db.js';
import type { WorkState } from '@platform/db/schema.js';
import type { ProjectChange, ProjectKind } from '@platform/integrations/contract/projects.js';
import { INTEGRATION_NAMES, PROJECT_TERMS, type Term } from '@platform/integrations/registry/vocabulary.js';
import { workItemId } from '@domains/model/keys.js';
import { isClosedWork } from '@domains/model/work/states.js';
import { projectItemId, type StoredProject } from '@domains/model/projects/store.js';

// A project as the dashboard shows it (#954): in the sidebar, under its
// repo, with its issues; and its page. Each issue with its id in the
// dashboard, so it opens like any other, and whether it's a work of ronin's.

export interface ProjectIssueView {
  // `owner/repo#21`, or `<workspace>/SAN-21`.
  item: string;
  key: string;
  title: string;
  url: string;
  // The tracker's name for its state.
  state: string;
  open: boolean;
  done: boolean;
  inRonin: boolean;
  // Someone handed it to ronin: one only imported isn't (#1292), nor one that ended and is open again (#1423); and the repo of ronin's work of it.
  delegated: boolean;
  repo: string | null;
  // Who has it in the tracker, and whether it began there; null, nobody or not known.
  assignee: string | null;
  started: boolean;
  changes: ProjectChange[];
}

export interface ProjectView {
  // `project:12`.
  id: string;
  repo: string;
  workspace: string;
  // The integration whose it is: jira, linear, github; and its name, «JIRA».
  tracker: string;
  trackerName: string;
  kind: ProjectKind;
  // What the tracker calls it (registry/vocabulary.ts): «épico», «milestone».
  term: Term;
  key: string | null;
  title: string;
  url: string;
  state: string;
  open: boolean;
  followed: boolean;
  // Nothing pending (#1352): only in Siguiendo, not in its repo.
  finished: boolean;
  issues: ProjectIssueView[];
  // The issue of a spec of ronin's whose parts are its issues (#1002,
  // #1141): Linear moves it into the project made for the spec. It's not
  // one of its issues (the parts are), and its PRs are its parts'.
  specs: ProjectSpecView[];
  readAt: string;
}

export interface ProjectSpecView {
  item: string;
  key: string;
  title: string;
}

export async function projectViews(db: Db, projects: Array<StoredProject & { followed?: boolean; finished?: boolean }>): Promise<ProjectView[]> {
  if (!projects.length) return [];

  const [workspaces, refs] = await Promise.all([
    db
      .selectFrom('tracker_projects')
      .innerJoin('workspaces', 'workspaces.id', 'tracker_projects.workspace_id')
      .innerJoin('connections', 'connections.id', 'tracker_projects.connection_id')
      .select(['tracker_projects.id', 'workspaces.slug', 'connections.integration'])
      .where(
        'tracker_projects.id',
        'in',
        projects.map((p) => p.id),
      )
      .execute(),
    roninWorks(db, projects),
  ]);
  const parts = await partsOf(db, projects);

  return projects.flatMap((p) => {
    const where = workspaces.find((w) => String(w.id) === p.id);
    if (!where) return [];

    return [
      {
        id: projectItemId(p.id),
        repo: p.repo,
        workspace: where.slug,
        tracker: where.integration,
        trackerName: INTEGRATION_NAMES[where.integration] ?? where.integration,
        kind: p.kind,
        term: PROJECT_TERMS[p.kind],
        key: p.key,
        title: p.title,
        url: p.url,
        state: p.stateName,
        open: p.open,
        followed: Boolean(p.followed),
        finished: Boolean(p.finished),
        issues: inOrder(
          p.children.filter((c) => !specOf(p, c, parts)),
          (c) => parts.get(`${p.connectionId}|${c.ref.id}`),
        ).map((c) => {
          const part = parts.get(`${p.connectionId}|${c.ref.id}`);
          const work = refs.get(`${p.connectionId}|${c.ref.id}`);

          return {
            item: workItemId(c.key, where.slug),
            key: c.key,
            title: c.title,
            url: c.url,
            state: c.stateName,
            open: c.open,
            done: c.done,
            inRonin: Boolean(part) || work !== undefined,
            delegated: Boolean(part) || (work !== undefined && work.state !== 'new' && !(c.open && isClosedWork(work.state))),
            repo: work?.repo ?? null,
            assignee: c.assignee ?? null,
            started: c.started ?? false,
            // A part's PR is linked in the tracker to its spec's issue: ronin's model says which is its.
            changes: c.changes.length || !part?.change ? c.changes : [part.change],
          };
        }),
        specs: p.children.filter((c) => specOf(p, c, parts)).map((c) => ({ item: workItemId(c.key, where.slug), key: c.key, title: c.title })),
        readAt: p.readAt.toISOString(),
      },
    ];
  });
}

// A part of a spec of ronin's (#1002): the tracker's issue of one of its
// tasks, with its work's issue and its PR.
interface Part {
  spec: string;
  // Its place in the spec, from 0.
  position: number;
  change: ProjectChange | null;
}

// The order the tracker gives isn't one (Linear's project gives the newest
// first): a spec's parts go by their place in it, first; the rest, as they
// were made, by the number of their key (SAN-21 before SAN-22, #41 before #42).
function inOrder<C extends { key: string }>(children: C[], partOf: (c: C) => Part | undefined): C[] {
  const numberOf = (key: string) => Number(/(\d+)$/.exec(key)?.[1] ?? Infinity);
  const rank = (c: C) => {
    const part = partOf(c);

    return part ? [0, part.spec, part.position] : [1, '', numberOf(c.key)];
  };

  return [...children].sort((a, b) => {
    const [ga, sa, na] = rank(a);
    const [gb, sb, nb] = rank(b);

    return Number(ga) - Number(gb) || String(sa).localeCompare(String(sb)) || Number(na) - Number(nb) || a.key.localeCompare(b.key);
  });
}

// Whether the child is the issue of a spec whose parts are in the project.
function specOf(p: StoredProject, c: StoredProject['children'][number], parts: Map<string, Part>): boolean {
  return p.children.some((other) => parts.get(`${p.connectionId}|${other.ref.id}`)?.spec === c.ref.id);
}

// Their issues that are parts of a spec: `<connection>|<external id>`.
async function partsOf(db: Db, projects: StoredProject[]): Promise<Map<string, Part>> {
  const ids = [...new Set(projects.flatMap((p) => p.children.map((c) => c.ref.id)))];
  if (!ids.length) return new Map();
  const rows = await db
    .selectFrom('external_refs as part')
    .innerJoin('tasks', 'tasks.id', 'part.entity_id')
    .innerJoin('external_refs as spec', (join) =>
      join
        .onRef('spec.entity_id', '=', 'tasks.work_id')
        .onRef('spec.connection_id', '=', 'part.connection_id')
        .on('spec.entity_type', '=', 'work')
        .on('spec.kind', '=', 'work'),
    )
    .leftJoin('changes', 'changes.id', 'tasks.change_id')
    .leftJoin('external_refs as pr', (join) => join.onRef('pr.entity_id', '=', 'changes.id').on('pr.entity_type', '=', 'change').on('pr.kind', '=', 'change'))
    .select([
      'part.connection_id',
      'part.external_id',
      'spec.external_id as spec',
      'tasks.position',
      'changes.state',
      'changes.draft',
      'pr.external_id as pr',
      'pr.url',
    ])
    .where('part.entity_type', '=', 'task')
    .where('part.kind', '=', 'work')
    .where('part.connection_id', 'in', [...new Set(projects.map((p) => p.connectionId))])
    .where('part.external_id', 'in', ids)
    .execute();

  return new Map(
    rows.map((r) => {
      const number = Number(/#(\d+)$/.exec(r.pr ?? '')?.[1]);
      const change: ProjectChange | null =
        r.state && r.pr && r.url && Number.isInteger(number)
          ? { url: r.url, number, state: r.state === 'open' && r.draft ? 'draft' : r.state, author: null }
          : null;

      return [`${r.connection_id}|${r.external_id}`, { spec: r.spec, position: r.position, change }];
    }),
  );
}

// Which of their issues are works of ronin's, `<connection>|<external id>`: their state, and their repo.
async function roninWorks(db: Db, projects: StoredProject[]): Promise<Map<string, { state: WorkState; repo: string | null }>> {
  const ids = [...new Set(projects.flatMap((p) => p.children.map((c) => c.ref.id)))];
  if (!ids.length) return new Map();
  const rows = await db
    .selectFrom('external_refs')
    .innerJoin('works', 'works.id', 'external_refs.entity_id')
    .leftJoin('projects', 'projects.id', 'works.project_id')
    .select(['external_refs.connection_id', 'external_refs.external_id', 'works.state', 'projects.repo'])
    .where('entity_type', '=', 'work')
    .where('kind', '=', 'work')
    .where('connection_id', 'in', [...new Set(projects.map((p) => p.connectionId))])
    .where('external_id', 'in', ids)
    .execute();

  return new Map(rows.map((r) => [`${r.connection_id}|${r.external_id}`, { state: r.state, repo: r.repo }]));
}

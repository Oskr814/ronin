import type { Db } from '@platform/db/db.js';
import type { ProjectChange, ProjectKind } from '@platform/integrations/contract/projects.js';
import { INTEGRATION_NAMES, PROJECT_TERMS, type Term } from '@platform/integrations/registry/vocabulary.js';
import { workItemId } from '@domains/model/keys.js';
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
  issues: ProjectIssueView[];
  readAt: string;
}

export async function projectViews(db: Db, projects: Array<StoredProject & { followed?: boolean }>): Promise<ProjectView[]> {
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
        issues: p.children.map((c) => ({
          item: workItemId(c.key, where.slug),
          key: c.key,
          title: c.title,
          url: c.url,
          state: c.stateName,
          open: c.open,
          done: c.done,
          inRonin: refs.has(`${p.connectionId}|${c.ref.id}`),
          changes: c.changes,
        })),
        readAt: p.readAt.toISOString(),
      },
    ];
  });
}

// Which of their issues are works of ronin's: `<connection>|<external id>`.
async function roninWorks(db: Db, projects: StoredProject[]): Promise<Set<string>> {
  const ids = [...new Set(projects.flatMap((p) => p.children.map((c) => c.ref.id)))];
  if (!ids.length) return new Set();
  const rows = await db
    .selectFrom('external_refs')
    .select(['connection_id', 'external_id'])
    .where('entity_type', '=', 'work')
    .where('kind', '=', 'work')
    .where('connection_id', 'in', [...new Set(projects.map((p) => p.connectionId))])
    .where('external_id', 'in', ids)
    .execute();

  return new Set(rows.map((r) => `${r.connection_id}|${r.external_id}`));
}

import { getDb } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import type { Access } from '@domains/access/types.js';
import { can } from '@domains/access/team.js';
import { sees } from '@domains/access/access.js';
import { GITHUB_KEY } from '@domains/model/keys.js';
import { projectById } from '@domains/model/projects/store.js';

// What is asked to be imported (#1292), by its id in the dashboard: a
// project (`project:12`), an issue of a workspace's tracker
// (`<workspace>/ENG-12`) or one of a repo (`owner/repo#12`); with its issues
// as the tracker has them now, and the repos they may go to.

export interface ImportTarget {
  connectionId: string;
  // The project's id in ronin; null for a single issue.
  projectId: string | null;
  works: ExternalWork[];
  // The workspace's, among the ones the person may act on; the first is where an issue goes by default.
  repos: string[];
}

const NOTHING = 'Eso no está en el tracker de un workspace tuyo.';
const nothing = () => new DomainError(NOTHING, { status: 404 });

export async function importTarget(access: Access, item: string): Promise<ImportTarget> {
  const project = /^project:(\d+)$/.exec(item)?.[1];
  const github = GITHUB_KEY.exec(item);
  const other = /^([\w-]+)\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(item);

  try {
    if (project) return await ofProject(access, project);
    if (github) return await ofIssue(access, { repo: github[1]! }, item);
    if (other) return await ofIssue(access, { slug: other[1]! }, other[2]!);
  } catch (error) {
    if (error instanceof IntegrationError && error.code === 'not_found') throw nothing();
    throw error;
  }

  throw nothing();
}

async function ofProject(access: Access, id: string): Promise<ImportTarget> {
  const project = await projectById(getDb(), id);
  if (!project || !sees(access, project.repo)) throw nothing();

  const workspace = await workspaceOf({ id: project.workspaceId });
  const repos = reposFor(access, workspace.repos, project.repo);
  const issues = await connectionRegistry().resolve(project.connectionId, 'issues');
  if (!issues.projects) throw nothing();
  const works = await issues.projects.works({ connectionId: project.connectionId, kind: 'project', id: project.externalId });

  return { connectionId: project.connectionId, projectId: project.id, works, repos };
}

async function ofIssue(access: Access, where: { repo: string } | { slug: string }, key: string): Promise<ImportTarget> {
  const { repos: all, connectionId } = await workspaceOf(where);
  if (!connectionId || !all.some((r) => sees(access, r))) throw nothing();

  const repos = reposFor(access, all, 'repo' in where ? where.repo : undefined);
  const issues = await connectionRegistry().resolve(connectionId, 'issues');
  // GitHub's id is its key; another tracker's is found by it.
  const work =
    'repo' in where
      ? await issues.get({ connectionId, kind: 'work', id: key })
      : (await issues.search(key, { first: 5 })).find((w) => w.key.toLowerCase() === key.toLowerCase());
  if (!work) throw nothing();

  return { connectionId, projectId: null, works: [work], repos };
}

function reposFor(access: Access, all: string[], first?: string): string[] {
  const repos = all.filter((r) => can(access, r, 'acciones'));
  if (!repos.length) throw new DomainError('Para importar hace falta el permiso de acciones en un repositorio del workspace.', { status: 403 });

  return first && repos.includes(first) ? [first, ...repos.filter((r) => r !== first)] : repos;
}

async function workspaceOf(where: { id: string } | { slug: string } | { repo: string }): Promise<{ connectionId: string | null; repos: string[] }> {
  let query = getDb()
    .selectFrom('workspaces')
    .innerJoin('projects', 'projects.workspace_id', 'workspaces.id')
    .innerJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .select(['connections.id as connectionId', 'connections.integration', 'projects.repo'])
    .where('connections.disabled_at', 'is', null)
    .orderBy('projects.repo');
  if ('id' in where) query = query.where('workspaces.id', '=', where.id);
  else if ('slug' in where) query = query.where('workspaces.slug', '=', where.slug);
  else
    query = query
      .where('connections.integration', '=', 'github')
      .where('workspaces.id', 'in', (eb) => eb.selectFrom('projects').select('projects.workspace_id').where('projects.repo', '=', where.repo));
  const rows = await query.execute();

  return { connectionId: rows[0]?.connectionId ?? null, repos: rows.map((r) => r.repo) };
}

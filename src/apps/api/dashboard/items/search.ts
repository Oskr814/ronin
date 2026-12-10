import type { RepoEntry } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import type { ExternalWork, IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { queueLabel } from './tracker.js';

// What the sidebar's search finds in each workspace's tracker (#501, step
// 3): the sidebar lists ronin's and what's assigned to the connection's
// account, and searching asks the tracker's own search for the rest, with
// the connection's permissions. A group per workspace, under its first repo
// (GitHub Issues: one per repo, its issues).

export interface SearchHit {
  // Its id in the dashboard: `<workspace>/ENG-12`, or `owner/repo#12`.
  item: string;
  key: string;
  title: string;
  url: string;
  open: boolean;
  // The tracker's name for its state («En curso»).
  state: string;
  // Who it's assigned to, as the tracker names them; null, nobody.
  assignee: string | null;
  // The model has it: its page is ronin's, open or closed.
  inRonin: boolean;
}

export interface SearchGroup {
  // «JIRA · KAN», «Linear · ENG», «GitHub · tienda».
  label: string;
  tracker: string;
  // Where it goes in the sidebar.
  repo: string;
  hits: SearchHit[];
  // There are more than these: a more precise search finds them.
  more: boolean;
  // The tracker didn't answer.
  failed?: true;
}

// How many a group shows.
export const SHOWN = 5;

const NAMES: Record<string, string> = { github: 'GitHub', linear: 'Linear', jira: 'JIRA', gitlab: 'GitLab' };

interface Scope {
  workspace: string;
  integration: string;
  connectionId: string;
  label: string;
  repos: string[];
}

export async function searchTrackers(repos: RepoEntry[], query: string): Promise<SearchGroup[]> {
  const q = query.trim();
  if (q.length < 2 && !/^#?\d+$/.test(q)) return [];

  const scopes = await scopesOf(repos);
  const groups = await Promise.all(
    scopes.flatMap((scope) =>
      // GitHub Issues: each repo's, in its own group.
      scope.integration === 'github' ? scope.repos.map((repo) => searchOne(scope, repo, q, true)) : [searchOne(scope, scope.repos[0]!, q, false)],
    ),
  );

  return groups;
}

async function searchOne(scope: Scope, repo: string, q: string, byRepo: boolean): Promise<SearchGroup> {
  const tracker = NAMES[scope.integration] ?? scope.integration;
  const label = byRepo ? `${tracker} · ${repo.split('/')[1]}` : scope.label;
  try {
    const issues: IssuesIntegration = await connectionRegistry().resolve(scope.connectionId, 'issues');
    const found = await issues.search(q, { first: SHOWN + 1, ...(byRepo ? { project: { repo } } : {}) });
    const known = await knownWorks(
      scope.connectionId,
      found.map((w) => w.ref.id),
    );
    const hits = found
      .slice(0, SHOWN)
      .map((w) => hitOf(w, byRepo ? `${repo}#${w.key.replace(/^.*#/, '')}` : `${scope.workspace}/${w.key}`, known.has(w.ref.id)));

    return { label, tracker, repo, hits, more: found.length > SHOWN };
  } catch (error) {
    log.error(`tablero: no se pudo buscar en ${label}`, error);
    return { label, tracker, repo, hits: [], more: false, failed: true };
  }
}

const hitOf = (w: ExternalWork, item: string, inRonin: boolean): SearchHit => ({
  item,
  key: w.key,
  title: w.title,
  url: w.url,
  open: w.status === 'open',
  state: w.stateName,
  assignee: w.assignee ? (w.assignee.login ?? w.assignee.id) : null,
  inRonin,
});

// The workspaces of the repos the person sees, with their tracker.
async function scopesOf(repos: RepoEntry[]): Promise<Scope[]> {
  const rows = await getDb()
    .selectFrom('workspaces')
    .innerJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
    .innerJoin('projects', 'projects.workspace_id', 'workspaces.id')
    .select(['workspaces.slug', 'workspaces.issues_scope', 'connections.id as connectionId', 'connections.integration', 'projects.repo'])
    .where('connections.disabled_at', 'is', null)
    .orderBy('workspaces.id')
    .orderBy('projects.repo')
    .execute();
  const mine = new Set(repos.map((r) => r.productRepo));
  const bySlug = new Map<string, Scope>();
  for (const row of rows) {
    if (!mine.has(row.repo)) continue;
    const scope = bySlug.get(row.slug) ?? {
      workspace: row.slug,
      integration: row.integration,
      connectionId: row.connectionId,
      label: queueLabel(row.integration, row.issues_scope),
      repos: [],
    };
    scope.repos.push(row.repo);
    bySlug.set(row.slug, scope);
  }

  return [...bySlug.values()];
}

async function knownWorks(connectionId: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await getDb()
    .selectFrom('external_refs')
    .select('external_id')
    .where('entity_type', '=', 'work')
    .where('connection_id', '=', connectionId)
    .where('external_id', 'in', ids)
    .execute();

  return new Set(rows.map((r) => r.external_id));
}

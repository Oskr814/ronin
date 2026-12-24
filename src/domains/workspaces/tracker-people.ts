import type { RepoEntry } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { log } from '@platform/logger.js';

// Who someone can be in a workspace's tracker, for Perfil: the people of
// its Linear team (#713) or the ones its JIRA project can assign (#1371),
// read by its connection (#1294). One per workspace the person sees that
// has the tracker chosen. Each read once every few minutes; a tracker that
// doesn't answer leaves its workspace out.

export interface TrackerPeople {
  // What the person's choice is kept under: the workspace's slug.
  key: string;
  name: string;
  repos: string[];
  // The team or the project, as people call it.
  team: string;
  // Linear's organization, or JIRA's site.
  workspace?: string;
  people: Array<{ id: string; name: string }>;
}

interface Scope {
  id: string;
  team: string;
  connectionId: string;
}

type Tracker = 'linear' | 'jira';

const TTL_MS = 10 * 60_000;

const SCOPES: Record<Tracker, (scope: Record<string, unknown> | null) => Scope | null> = {
  linear: (scope) => {
    const linear = scope?.linear as { connectionId?: string; teamId?: string; teamKey?: string } | undefined;
    return linear?.connectionId && linear.teamId ? { id: linear.teamId, team: linear.teamKey ?? '', connectionId: linear.connectionId } : null;
  },
  jira: (scope) => {
    const jira = scope?.jira as { connectionId?: string; projectKey?: string } | undefined;
    return jira?.connectionId && jira.projectKey ? { id: jira.projectKey, team: jira.projectKey, connectionId: jira.connectionId } : null;
  },
};

const cache = new Map<string, { at: number; people: TrackerPeople['people'] | null }>();

async function peopleOf(tracker: Tracker, slug: string, scope: Scope, now: number): Promise<TrackerPeople['people'] | null> {
  const id = `${tracker}:${slug}:${scope.connectionId}:${scope.id}`;
  const cached = cache.get(id);
  if (cached && now - cached.at < TTL_MS) return cached.people;

  let people = cached?.people ?? null;
  try {
    const issues = await connectionRegistry().resolve(scope.connectionId, 'issues');
    const read = issues.assignable ? await issues.assignable() : ((await issues.planning?.())?.people ?? []);
    people = [...read].sort((a, b) => a.name.localeCompare(b.name, 'es'));
  } catch (error) {
    log.error(`ajustes: no se pudieron leer las personas de ${scope.team} para ${slug}`, error);
  }
  cache.set(id, { at: now, people });

  return people;
}

async function trackerPeople(tracker: Tracker, entries: RepoEntry[], now: number): Promise<TrackerPeople[]> {
  const db = getDb();
  const seen = new Set(entries.map((e) => e.productRepo));
  const [rows, projects, connections] = await Promise.all([
    db.selectFrom('workspaces').select(['id', 'slug', 'name', 'issues_scope']).execute(),
    db.selectFrom('projects').select(['workspace_id', 'repo']).where('archived_at', 'is', null).execute(),
    db.selectFrom('connections').select(['id', 'config']).where('integration', '=', tracker).execute(),
  ]);

  const found = await Promise.all(
    rows.map(async (w): Promise<TrackerPeople | null> => {
      const scope = SCOPES[tracker](w.issues_scope as Record<string, unknown> | null);
      const connection = scope && connections.find((c) => c.id === scope.connectionId);
      const repos = projects.filter((p) => p.workspace_id === w.id).map((p) => p.repo);
      if (!scope || !connection || !repos.some((r) => seen.has(r))) return null;

      const people = await peopleOf(tracker, w.slug, scope, now);
      const { org, site } = connection.config as { org?: unknown; site?: unknown };
      const where = tracker === 'linear' ? org : typeof site === 'string' ? site.replace(/^https:\/\//, '') : undefined;

      return people && { key: w.slug, name: w.name, repos, team: scope.team, ...(typeof where === 'string' ? { workspace: where } : {}), people };
    }),
  );

  return found.filter((t) => t !== null);
}

export const linearTeams = (entries: RepoEntry[], now = Date.now()) => trackerPeople('linear', entries, now);

export const jiraProjects = (entries: RepoEntry[], now = Date.now()) => trackerPeople('jira', entries, now);

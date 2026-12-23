import { sql } from 'kysely';
import { getDb, type Db } from '@platform/db/db.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { ProjectRef } from '@platform/integrations/contract/code.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { githubConnection } from './credentials.js';
import { connectionRegistry, type ConnectionRegistry } from './registry.js';

// The issues integration of a repo (#970, stage 2), as codeOf is its code
// one (code-of.ts): the issues connection of the repo's workspace. One whose
// workspace has none, or has it disabled, says so instead of going to
// GitHub (#1294). Only a repo that isn't in a workspace yet goes with the
// installation's GitHub connection. Which connection a repo goes with is
// read again after a minute.

export interface RepoIssues {
  connectionId: string;
  // The connection's integration ('github', 'linear', 'jira') and its site.
  integration: string;
  site: string;
  issues: IssuesIntegration;
  project: ProjectRef;
  // The ref of the repo's work with that number (GitHub's #12), where the
  // tracker numbers its works by repo (workRef); null where it doesn't.
  work(number: number): ExternalRef | null;
}

export interface IssuesOfOptions {
  db: () => Db;
  registry: () => ConnectionRegistry;
  ttlMs?: number;
  now?: () => number;
}

export interface IssuesOf {
  issuesOf(repo: string): Promise<RepoIssues>;
  // A workspace's connection changed (Ajustes): read again.
  forget(): void;
}

interface IssuesConnection {
  id: string;
  integration: string;
  site: string;
}

const TTL_MS = 60_000;

export function createIssuesOf(opts: IssuesOfOptions): IssuesOf {
  const ttl = opts.ttlMs ?? TTL_MS;
  const now = opts.now ?? Date.now;
  const known = new Map<string, { at: number; connection: Promise<IssuesConnection> }>();

  async function read(repo: string): Promise<IssuesConnection> {
    const db = opts.db();
    const own = await db
      .selectFrom('projects')
      .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
      .leftJoin('connections', 'connections.id', 'workspaces.issues_connection_id')
      .select(['connections.id', 'connections.integration', 'connections.config', 'connections.disabled_at'])
      .where(sql<string>`lower(projects.repo)`, '=', repo.toLowerCase())
      .executeTakeFirst();
    if (own?.disabled_at)
      throw new IntegrationError('not_found', `La integración de issues de ${repo} está desactivada: se vuelve a conectar en Ajustes → Workspaces`);

    const row = own ?? (await githubConnection(db));
    if (!row?.id || !row.integration)
      throw new IntegrationError('not_found', `${repo} no tiene una integración de issues: falta conectarla en Ajustes → Workspaces`);

    const site = typeof row.config?.site === 'string' ? row.config.site : '';

    return { id: row.id, integration: row.integration, site };
  }

  function connectionOf(repo: string): Promise<IssuesConnection> {
    const key = repo.toLowerCase();
    const hit = known.get(key);
    if (hit && now() - hit.at < ttl) return hit.connection;

    const connection = read(repo);
    known.set(key, { at: now(), connection });
    connection.catch(() => {
      if (known.get(key)?.connection === connection) known.delete(key);
    });

    return connection;
  }

  return {
    async issuesOf(repo) {
      const connection = await connectionOf(repo);
      const issues = await opts.registry().resolve(connection.id, 'issues');
      const project = { repo };

      return {
        connectionId: connection.id,
        integration: connection.integration,
        site: connection.site,
        issues,
        project,
        work: (number) => issues.workRef?.(project, number) ?? null,
      };
    },

    forget() {
      known.clear();
    },
  };
}

let shared: IssuesOf | undefined;

function processIssuesOf(): IssuesOf {
  shared ??= createIssuesOf({ db: getDb, registry: connectionRegistry });

  return shared;
}

// The issues integration of the repo, through the process's registry.
export function issuesOf(repo: string): Promise<RepoIssues> {
  return processIssuesOf().issuesOf(repo);
}

// A workspace's issues connection changed: the next issuesOf reads it again.
export function forgetIssuesOf(): void {
  processIssuesOf().forget();
}

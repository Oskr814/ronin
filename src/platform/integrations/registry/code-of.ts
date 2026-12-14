import { sql } from 'kysely';
import { getDb, type Db } from '@platform/db/db.js';
import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { CodeCapabilities, CodeIntegration, ProjectRef } from '@platform/integrations/contract/code.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { githubConnection } from './credentials.js';
import { connectionRegistry, type ConnectionRegistry } from './registry.js';

// The code integration of a repo (#970, stage 2): what the dashboard, the
// tick, the webhooks and the domains talk to, never GitHub's API directly.
// The connection is the code one of the repo's workspace; a repo whose
// workspace has none (or isn't in one yet) goes with the installation's
// GitHub connection, as identities.ts does. The adapter comes from the
// registry, built once per connection and kept for the process; which
// connection a repo goes with is read again after a minute.
//
// personIdentity is who the person logged into the dashboard is in that
// integration, to write as them (`as` in the contract): the account they
// connected in «Mis cuentas» (#617, person_accounts). The registry finds
// that same account by its id and writes with its token (store.ts,
// person and tokenOf), the one the dashboard's session carries
// (apps/api/http/tailnet.ts). In personal mode, without one connected,
// the dev is the connection's own account.

export interface RepoCode {
  connectionId: string;
  // The connection's integration ('github') and its site ('' for github.com).
  integration: string;
  site: string;
  code: CodeIntegration;
  project: ProjectRef;
  // The ref of the repo's change with that number (a pull request's).
  change(number: number): ExternalRef;
}

// What a page says when the person has no account to write with.
export const NOT_CONNECTED = 'Para hacerlo a tu nombre, conecta tu cuenta en Ajustes → Perfil → Mis cuentas.';

export interface CodeOfOptions {
  db: () => Db;
  registry: () => ConnectionRegistry;
  // How long which connection a repo goes with is kept.
  ttlMs?: number;
  now?: () => number;
}

export interface CodeOf {
  codeOf(repo: string): Promise<RepoCode>;
  personIdentity(login: string, repo: RepoCode): Promise<IdentityRef>;
  // A workspace's connection changed (Ajustes): read again.
  forget(): void;
}

interface CodeConnection {
  id: string;
  integration: string;
  site: string;
}

const TTL_MS = 60_000;

export function createCodeOf(opts: CodeOfOptions): CodeOf {
  const ttl = opts.ttlMs ?? TTL_MS;
  const now = opts.now ?? Date.now;
  const known = new Map<string, { at: number; connection: Promise<CodeConnection> }>();

  async function read(repo: string): Promise<CodeConnection> {
    const db = opts.db();
    const own = await db
      .selectFrom('projects')
      .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
      .innerJoin('connections', 'connections.id', 'workspaces.code_connection_id')
      .select(['connections.id', 'connections.integration', 'connections.config'])
      .where(sql<string>`lower(projects.repo)`, '=', repo.toLowerCase())
      .where('connections.disabled_at', 'is', null)
      .executeTakeFirst();
    const row = own ?? (await githubConnection(db));
    if (!row) throw new IntegrationError('not_found', `${repo} no tiene una integración de código: falta conectarla en Ajustes → Workspaces`);

    const site = typeof row.config.site === 'string' ? row.config.site : '';

    return { id: row.id, integration: row.integration, site };
  }

  function connectionOf(repo: string): Promise<CodeConnection> {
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
    async codeOf(repo) {
      const connection = await connectionOf(repo);
      const code = await opts.registry().resolve(connection.id, 'code');
      const project = { repo };

      return {
        connectionId: connection.id,
        integration: connection.integration,
        site: connection.site,
        code,
        project,
        change: (number) => code.changeRef(project, number),
      };
    },

    async personIdentity(login, repo) {
      const row = await opts
        .db()
        .selectFrom('person_accounts')
        .innerJoin('users', 'users.id', 'person_accounts.user_id')
        .select(['person_accounts.account_id', 'person_accounts.account_login'])
        .where('person_accounts.integration', '=', repo.integration)
        .where('person_accounts.site', '=', repo.site)
        .where(sql<string>`lower(users.login)`, '=', login.toLowerCase())
        .where('users.disabled_at', 'is', null)
        .executeTakeFirst();
      if (row) return { id: row.account_id, ...(row.account_login ? { login: row.account_login } : {}) };

      const actor = repo.code.actor;
      if (actor.profile === 'personal' && actor.identity) return actor.identity;

      throw new IntegrationError('unauthorized', NOT_CONNECTED);
    },

    forget() {
      known.clear();
    },
  };
}

let shared: CodeOf | undefined;

function processCodeOf(): CodeOf {
  shared ??= createCodeOf({ db: getDb, registry: connectionRegistry });

  return shared;
}

// The code integration of the repo, through the process's registry.
export function codeOf(repo: string): Promise<RepoCode> {
  return processCodeOf().codeOf(repo);
}

// Who the dashboard's person (their login in ronin, session.login) is in
// the repo's code integration: `as` for what they write. Without an
// account to write with, unauthorized with NOT_CONNECTED.
export function personIdentity(login: string, repo: RepoCode): Promise<IdentityRef> {
  return processCodeOf().personIdentity(login, repo);
}

// What each repo's code integration can do (#970), for the dashboard: it
// doesn't offer what the integration hasn't got (Visto, a pending review).
// A repo whose integration can't be built yet is left out: the dashboard
// goes on as with GitHub.
export async function codeCapabilities(repos: string[]): Promise<Record<string, CodeCapabilities>> {
  const read = await Promise.all(
    repos.map(async (repo) => {
      try {
        return [[repo, { ...(await codeOf(repo)).code.capabilities }] as const];
      } catch {
        return [];
      }
    }),
  );

  return Object.fromEntries(read.flat());
}

// A workspace's code connection changed: the next codeOf reads it again.
export function forgetCodeOf(): void {
  processCodeOf().forget();
}

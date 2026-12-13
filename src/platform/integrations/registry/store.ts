import { sql, type Selectable } from 'kysely';
import { unseal } from '@platform/crypto/sealed.js';
import { PERSON_ACCOUNT_PURPOSE } from './purpose.js';
import type { Db } from '@platform/db/db.js';
import type { ConnectionsTable } from '@platform/db/schema.js';
import type { IdentityRef } from '@platform/integrations/contract/common.js';

// Where the connection registry reads from (registry.ts): the connections,
// the repos they cover and the people behind an account; and a person's own
// GitHub token, to merge in their name. Interfaces, so the tests give their
// own and the local install (personal mode, S3 step 4) can hand over the
// dev's token.

export type ConnectionRow = Pick<
  Selectable<ConnectionsTable>,
  'id' | 'integration' | 'name' | 'roles' | 'actor_profile' | 'credential_kind' | 'credential_sealed' | 'config' | 'disabled_at'
>;

// A ronin user, through their account in an integration.
export interface Person {
  userId: string;
  // Their login in that integration, when it has one.
  login: string | null;
}

export interface ConnectionStore {
  connection(id: string): Promise<ConnectionRow | null>;
  // The repos of the projects of the workspaces that use this connection
  // for that role, sorted.
  repos(connectionId: string, role: 'issues' | 'code'): Promise<string[]>;
  // Whose account `as` is in that integration and site (identity_accounts),
  // if it's a user who isn't disabled.
  person(integration: string, site: string, as: IdentityRef): Promise<Person | null>;
  // The Linear teams of the workspaces that use this connection for their
  // issues (issues_scope.linear), each once (#501, B6c).
  linearTeams(connectionId: string): Promise<string[]>;
  // The JIRA projects of the workspaces that use this connection for their
  // issues (issues_scope.jira), each once (#501).
  jiraProjects(connectionId: string): Promise<string[]>;
}

export interface PersonTokens {
  // Their GitHub token, or null when they have none ronin may use now.
  tokenOf(person: Person): Promise<string | null>;
}

export function dbConnectionStore(db: Db): ConnectionStore {
  return {
    async connection(id) {
      const row = await db
        .selectFrom('connections')
        .select(['id', 'integration', 'name', 'roles', 'actor_profile', 'credential_kind', 'credential_sealed', 'config', 'disabled_at'])
        .where('id', '=', id)
        .executeTakeFirst();

      return row ?? null;
    },

    async repos(connectionId, role) {
      const column = role === 'issues' ? 'workspaces.issues_connection_id' : 'workspaces.code_connection_id';
      const rows = await db
        .selectFrom('projects')
        .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
        .select('projects.repo')
        .distinct()
        .where(column, '=', connectionId)
        .orderBy('projects.repo')
        .execute();

      return rows.map((r) => r.repo);
    },

    async jiraProjects(connectionId) {
      const rows = await db.selectFrom('workspaces').select('issues_scope').where('issues_connection_id', '=', connectionId).execute();
      const projects = rows.flatMap((r) => {
        const jira = (r.issues_scope as { jira?: { connectionId?: unknown; projectKey?: unknown } } | null)?.jira;
        return jira?.connectionId === connectionId && typeof jira.projectKey === 'string' ? [jira.projectKey] : [];
      });

      return [...new Set(projects)].sort();
    },

    async linearTeams(connectionId) {
      const rows = await db.selectFrom('workspaces').select('issues_scope').where('issues_connection_id', '=', connectionId).execute();
      const teams = rows.flatMap((r) => {
        const linear = (r.issues_scope as { linear?: { connectionId?: unknown; teamId?: unknown } } | null)?.linear;
        return linear?.connectionId === connectionId && typeof linear.teamId === 'string' ? [linear.teamId] : [];
      });

      return [...new Set(teams)].sort();
    },

    // First by the account a person connected in «Mis cuentas» (#617), by
    // its id: the one the dashboard writes as (code-of.ts, personIdentity),
    // whose token tokenOf gives. Then by the model's accounts: by their id;
    // or by their login, while the GitHub accounts the import made carry
    // the login as their id (model/bootstrap.ts).
    async person(integration, site, as) {
      const connected = await db
        .selectFrom('person_accounts')
        .innerJoin('users', 'users.id', 'person_accounts.user_id')
        .select(['users.id as userId', 'person_accounts.account_login as login'])
        .where('person_accounts.integration', '=', integration)
        .where('person_accounts.site', '=', site)
        .where('person_accounts.account_id', '=', as.id)
        .where('users.disabled_at', 'is', null)
        .executeTakeFirst();
      if (connected) return { userId: connected.userId, login: connected.login };

      const row = await db
        .selectFrom('identity_accounts')
        .innerJoin('users', 'users.id', 'identity_accounts.user_id')
        .select(['users.id as userId', 'identity_accounts.login'])
        .where('identity_accounts.integration', '=', integration)
        .where('identity_accounts.site', '=', site)
        .where('users.disabled_at', 'is', null)
        .where((eb) => {
          const byId = eb('identity_accounts.external_id', '=', as.id);
          if (!as.login) return byId;

          return eb.or([byId, eb('identity_accounts.external_id', '=', as.login), eb('identity_accounts.login', '=', as.login)]);
        })
        .orderBy(sql`identity_accounts.external_id = ${as.id}`, 'desc')
        .executeTakeFirst();

      return row ? { userId: row.userId, login: row.login } : null;
    },
  };
}

// What the dashboard seals the GitHub tokens it hands out with
// (apps/api/http/tokens.ts, dashboard_tokens).
export const DASHBOARD_TOKEN_PURPOSE = 'dashboard-token';

// A person's token from the dashboard: the newest one kept for their login
// since their session started, while that session lasts. Logging in again
// ends the other sessions and revokes the token before (apps/api/http/
// auth.ts), and logging out ends it, so outside a live session there's no
// token to use.
// A person's own GitHub token, connected in «Mis cuentas» (#617), opened
// with the connections' key; null without one.
export async function personGithubToken(db: Db, userId: string, connectionsKey: string): Promise<string | null> {
  if (!connectionsKey) return null;
  const row = await db
    .selectFrom('person_accounts')
    .select('token_sealed')
    .where('user_id', '=', userId)
    .where('integration', '=', 'github')
    .executeTakeFirst();
  return row ? unseal(row.token_sealed, connectionsKey, PERSON_ACCOUNT_PURPOSE) : null;
}

export function dashboardTokens(db: Db, opts: { secret: string; sessionDays: number; connectionsKey?: string }): PersonTokens {
  return {
    async tokenOf(person) {
      // The account the person connected in «Mis cuentas» (#617), first.
      const own = opts.connectionsKey ? await personGithubToken(db, person.userId, opts.connectionsKey) : null;
      if (own) return own;
      if (!person.login || !opts.secret) return null;

      const session = await db
        .selectFrom('dashboard_sessions')
        .select('created_at')
        .where('login', '=', person.login)
        .where('expires_at', '>', sql<Date>`now()`)
        .orderBy('created_at', 'desc')
        .executeTakeFirst();
      if (!session) return null;

      const rows = await db
        .selectFrom('dashboard_tokens')
        .select('token')
        .where('login', '=', person.login)
        .where('created_at', '>=', session.created_at)
        .where('created_at', '>', sql<Date>`now() - ${opts.sessionDays} * interval '1 day'`)
        .orderBy('created_at', 'desc')
        .execute();

      for (const row of rows) {
        const token = unseal(row.token, opts.secret, DASHBOARD_TOKEN_PURPOSE);
        if (token) return token;
      }

      return null;
    },
  };
}

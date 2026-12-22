import { config } from '@platform/config/config.js';
import { unseal } from '@platform/crypto/sealed.js';
import { CONNECTION_CREDENTIAL_PURPOSE } from './purpose.js';
import { getDb, type Db } from '@platform/db/db.js';
import { rememberedRepoCi } from '@platform/state/local-state.js';
import type { ActorProfile, IntegrationRole } from '@platform/db/schema.js';
import type { RateLimitReading } from '@platform/integrations/github/rate-limit-headers.js';
import { noteRateLimit } from '@platform/integrations/github/rate-limit.js';
import type { AgentIntegration, AgentModel } from '@platform/integrations/contract/agent.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import { sameIdentity, type IdentityRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import type { NotifyIntegration } from '@platform/integrations/contract/notify.js';
import { ClaudeAgent } from '@platform/integrations/claude/agent.js';
import { CodexAgent } from '@platform/integrations/codex/agent.js';
import { GithubClient } from '@platform/integrations/github/client.js';
import { GithubCode, type GithubMergeMethod } from '@platform/integrations/github/code.js';
import { GithubIssues } from '@platform/integrations/github/issues.js';
import { viewerOf } from '@platform/integrations/github/shared.js';
import {
  appConfigOf,
  appSecretsOf,
  botLogin,
  InstallationTokens,
  installationTokens,
  type AppConfig,
  type AppSecrets,
} from '@platform/integrations/github/app.js';
import { fetchTransport, LinearClient, type LinearTransport } from '@platform/integrations/linear/client.js';
import { LinearIssues } from '@platform/integrations/linear/issues.js';
import { stateMapOf } from '@platform/integrations/contract/states.js';
import type { JiraTransport } from '@platform/integrations/jira/client.js';
import { jiraRole } from './jira.js';
import { connectedTokens, dbConnectionStore, type ConnectionRow, type ConnectionStore, type PersonTokens } from './store.js';

// The connection registry (#501, S3 step 1, docs/INTEGRATIONS.md §4, §7):
// a connection's id and a role in, that connection's adapter out, built
// from its `connections` row and kept for the life of the process. It's
// what the outbox's dispatcher resolves each write with (it satisfies
// domains/model/outbox's IntegrationRegistry), and what the core will call to
// read.
//
// From the row:
// - The integration is the `integration` column: GitHub (issues, code) and
//   Claude (agent) have adapters; the rest say unsupported.
// - The credential: `credential_sealed` if there is one, opened with the
//   registry's `credentialSecret`; else, with `credential_kind` 'token',
//   the environment variable that `config.tokenEnv` names (the value never
//   goes into the row). A GitHub App ('app') comes with S4. A token that
//   isn't there is unauthorized, saying what to set. A GitHub App ('app',
//   #610): its secrets sealed, which App and installation in `config.app`;
//   every call goes with the installation's token, minted again before it
//   runs out, and the account is the App's bot.
// - The actor: `actor_profile`, and the account from `config.userId` and
//   `config.login`; without the id, GET /user once with the connection's
//   token (not written back to the row).
// - Per role, `config.issues` ({ repos, webhooks }) and
//   `config.code` ({ nativeAutoMerge, mergeMethod, webhooks }). Without
//   `config.issues.repos`, the issues cover the repos of the projects of
//   the workspaces that use this connection for their issues.
//
// A Claude connection is an account of a subscription (`credential_kind`
// 'subscription', `config.account` and `config.claudeConfigDir`): its
// agent is a ClaudeAgent, a workspace's service account unless the row
// says `personal`. Its token is the account's own, sealed per account
// (platform/claude/claude-tokens.ts): nothing of it is in the row. There's
// no API key fallback (§4). A Codex connection is the same for a Codex
// account (#921): `config.account` and `config.codexHome`, where its
// `codex login` is.
//
// The notify role comes with its adapter (mail): for now it says
// unsupported.

export interface RoleIntegrations {
  issues: IssuesIntegration;
  code: CodeIntegration;
  agent: AgentIntegration;
  notify: NotifyIntegration;
}

export type RegistryRole = keyof RoleIntegrations;

export interface ConnectionRegistry {
  resolve<R extends RegistryRole>(connectionId: string, role: R): Promise<RoleIntegrations[R]>;
  // A connection's row changed (or any, without an id): the next resolve
  // builds it again.
  forget(connectionId?: string): void;
  // Forgets the connections whose credential isn't the one they were built
  // with (another in the row, taken away, or disabled), whichever process
  // changed it. Says which.
  forgetChanged(): Promise<string[]>;
}

export interface RegistryOptions {
  store: ConnectionStore;
  // A person's own GitHub token, to merge in their name.
  personTokens: PersonTokens;
  // Where `config.tokenEnv` is read; process.env by default.
  env?: Record<string, string | undefined>;
  // The GitHub API's root: config.githubApiUrl unless a test's simulator.
  githubUrl?: string;
  // Opens `credential_sealed`. Without it, a sealed credential is
  // unauthorized.
  credentialSecret?: string;
  // Every answer's rate limit, with the token that spent it. By default,
  // into the quota registry, which only keeps ronin's own token's
  // (integrations/github/rate-limit.ts).
  onRateLimit?: (token: string, reading: RateLimitReading) => void | Promise<void>;
  timeoutMs?: number;
  // How a Linear key reaches Linear: its API, unless a test's simulator.
  linearTransport?: (key: string) => LinearTransport;
  // How a JIRA credential reaches its site: its API, unless a test's simulator.
  jiraTransport?: (credential: { site: string; email: string; token: string }) => JiraTransport;
  // Where a GitHub App's installation tokens are minted and kept (#610).
  installations?: InstallationTokens;
  // An agent account's models, as ronin read them last (#1019): what a
  // Codex connection runs ronin's sizes with when it doesn't say (#1048).
  agentModels?: (integration: string, account: string) => Promise<readonly AgentModel[]>;
}

export { CONNECTION_CREDENTIAL_PURPOSE } from './purpose.js';

const ROLES: ReadonlySet<string> = new Set<RegistryRole>(['issues', 'code', 'agent', 'notify']);

const MERGE_METHODS: ReadonlySet<string> = new Set<GithubMergeMethod>(['merge', 'squash', 'rebase']);

// What a GitHub connection's roles share: its own client and the account it writes as.
interface GithubParts {
  client: GithubClient;
  profile: ActorProfile;
  identity: IdentityRef;
}

interface Built {
  row: ConnectionRow;
  github: GithubParts | null;
  // A Linear connection's key (#501, B6c).
  linear?: { key: string };
  // A JIRA connection's credential, opened: JSON with its site, e-mail and token.
  jira?: { credential: string };
  roles: Map<RegistryRole, Promise<unknown>>;
}

export function createConnectionRegistry(opts: RegistryOptions): ConnectionRegistry {
  const env = opts.env ?? process.env;
  const githubUrl = opts.githubUrl ?? config.githubApiUrl;
  const onRateLimit = opts.onRateLimit ?? ((token: string, reading: RateLimitReading) => noteRateLimit(token, reading));
  const connections = new Map<string, Promise<Built>>();
  const installations = opts.installations ?? new InstallationTokens({ baseUrl: githubUrl });

  // A failure isn't kept: the next resolve tries again (the token may be set by then).
  function cached<K, V>(map: Map<K, Promise<V>>, key: K, build: () => Promise<V>): Promise<V> {
    const hit = map.get(key);
    if (hit) return hit;

    const pending = build();
    map.set(key, pending);
    pending.catch(() => {
      if (map.get(key) === pending) map.delete(key);
    });

    return pending;
  }

  function clientWith(token: string | (() => Promise<string>), own: boolean): GithubClient {
    // The token each answer's limit was spent with: an App's changes every hour.
    let last = typeof token === 'string' ? token : '';
    const current =
      typeof token === 'string'
        ? token
        : async () => {
            last = await token();
            return last;
          };
    return new GithubClient({
      token: current,
      baseUrl: githubUrl,
      ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      ...(own ? { onRateLimit: (reading: RateLimitReading) => onRateLimit(last, reading) } : {}),
    });
  }

  async function build(connectionId: string): Promise<Built> {
    const row = /^\d+$/.test(connectionId) ? await opts.store.connection(connectionId) : null;
    if (!row) throw new IntegrationError('not_found', `no hay una conexión ${connectionId}`);
    if (row.disabled_at) throw new IntegrationError('unauthorized', `la conexión ${row.name} está desactivada`);
    if (row.integration === 'claude' || row.integration === 'codex') return { row, github: null, roles: new Map() };
    if (row.integration === 'linear') return { row, github: null, linear: { key: credentialOf(row) }, roles: new Map() };
    if (row.integration === 'jira') return { row, github: null, jira: { credential: credentialOf(row) }, roles: new Map() };
    if (row.integration !== 'github')
      throw new IntegrationError('unsupported', `la conexión ${row.name} es de ${row.integration}, que todavía no tiene adaptador`);
    if (!row.actor_profile) throw new IntegrationError('invalid', `la conexión ${row.name} no tiene perfil de actor (actor_profile)`);

    if (row.credential_kind === 'app') {
      const { app, secrets } = appOf(row);
      const client = clientWith(() => installations.token(row.id, app, secrets.privateKey), true);
      return { row, github: { client, profile: row.actor_profile, identity: await botOf(app, client) }, roles: new Map() };
    }

    const token = credentialOf(row);
    const client = clientWith(token, true);
    const identity = await identityOf(row, client);

    return { row, github: { client, profile: row.actor_profile, identity }, roles: new Map() };
  }

  // A GitHub App's connection (#610): which App and installation, and its secrets.
  function appOf(row: ConnectionRow): { app: AppConfig; secrets: AppSecrets } {
    const app = appConfigOf(row.config);
    if (!app) throw new IntegrationError('invalid', `${row.name}: falta config.app (el id de la GitHub App, su slug y la instalación)`);
    if (!row.credential_sealed) throw new IntegrationError('unauthorized', `${row.name}: falta la clave privada de la GitHub App`);
    if (!opts.credentialSecret) throw new IntegrationError('unauthorized', `la credencial de ${row.name} está cifrada y falta la clave para abrirla`);
    const opened = unseal(row.credential_sealed, opts.credentialSecret, CONNECTION_CREDENTIAL_PURPOSE);
    const secrets = opened ? appSecretsOf(opened) : null;
    if (!secrets)
      throw new IntegrationError('unauthorized', `la credencial de ${row.name} no abre con esta clave, o no es de una GitHub App: hay que guardarla de nuevo`);
    return { app, secrets };
  }

  // The App's bot: its id, once known, from the row; else GitHub's user of
  // that name (an installation token has no GET /user).
  async function botOf(app: AppConfig, client: GithubClient): Promise<IdentityRef> {
    const login = botLogin(app.slug);
    if (app.botId) return { id: app.botId, login };
    const { data } = await client.rest<{ id: number }>('GET', `/users/${encodeURIComponent(login)}`);
    return { id: String(data.id), login };
  }

  function credentialOf(row: ConnectionRow): string {
    if (row.credential_sealed) {
      if (!opts.credentialSecret) throw new IntegrationError('unauthorized', `la credencial de ${row.name} está cifrada y falta la clave para abrirla`);

      const token = unseal(row.credential_sealed, opts.credentialSecret, CONNECTION_CREDENTIAL_PURPOSE);
      if (!token) throw new IntegrationError('unauthorized', `la credencial de ${row.name} no abre con esta clave: hay que guardarla de nuevo`);

      return token;
    }

    if (row.integration === 'linear') throw new IntegrationError('unauthorized', `${row.name}: falta la key de Linear; hay que guardarla en sus ajustes`);
    if (row.integration === 'jira') throw new IntegrationError('unauthorized', `${row.name}: falta el token de JIRA; hay que guardarlo en sus ajustes`);
    if (row.credential_kind !== 'token')
      throw new IntegrationError('unsupported', `${row.name}: una credencial ${row.credential_kind ?? 'sin tipo'} no sirve para GitHub`);

    const name = stringOf(row.config.tokenEnv);
    if (!name) throw new IntegrationError('unauthorized', `${row.name}: falta config.tokenEnv, la variable de entorno con el token`);

    const token = env[name];
    if (!token) throw new IntegrationError('unauthorized', `${row.name}: falta el token; pon ${name} en el .env`);

    return token;
  }

  // The account the connection's token writes as. With only a login, GET
  // /user says its id, and has to agree with that login.
  async function identityOf(row: ConnectionRow, client: GithubClient): Promise<IdentityRef> {
    const login = stringOf(row.config.login);
    const userId = stringOf(row.config.userId);
    if (userId) return { id: userId, ...(login ? { login } : {}) };

    const viewer = await viewerOf(client);
    if (login && viewer.login?.toLowerCase() !== login.toLowerCase()) {
      throw new IntegrationError('unauthorized', `${row.name}: el token es de ${viewer.login}, no de ${login}`);
    }

    return viewer;
  }

  // A person's own client, to write as them (merging, what they write on an
  // issue): theirs from «Mis cuentas»; with `personal`, the dev is the
  // connection's own account.
  async function clientFor(row: ConnectionRow, github: GithubParts, as: IdentityRef): Promise<GithubClient> {
    if (github.profile === 'personal' && sameIdentity(as, github.identity)) return github.client;

    const who = as.login ?? as.id;
    const person = await opts.store.person(row.integration, siteOf(row), as);
    if (!person)
      throw new IntegrationError('unauthorized', `${who} no tiene una cuenta de ronin enlazada: tiene que entrar al tablero para hacerlo a su nombre`);

    const token = await opts.personTokens.tokenOf(person);
    if (!token)
      throw new IntegrationError(
        'unauthorized',
        `${who} no tiene su cuenta conectada en Ajustes → Perfil → Mis cuentas: tiene que conectarla para hacerlo a su nombre`,
      );

    return clientWith(token, false);
  }

  async function buildRole(built: Built, role: RegistryRole): Promise<unknown> {
    const { row, github } = built;
    if (!row.roles.includes(role as IntegrationRole)) throw new IntegrationError('unsupported', `la conexión ${row.name} no tiene el rol ${role}`);
    if (built.linear) return linearRole(row, built.linear.key, role);
    if (built.jira) return jiraRole(row, built.jira.credential, role, opts.store, opts.jiraTransport);
    if (!github) return row.integration === 'codex' ? codexRole(row, role) : claudeRole(row, role);

    const base = { connectionId: row.id, client: github.client, profile: github.profile, identity: github.identity };

    if (role === 'issues') {
      const conf = objectOf(row.config.issues);
      const repos = stringsOf(conf.repos) ?? (await opts.store.repos(row.id, 'issues'));
      // Its code's repos too, to write to the GitHub issues made there.
      const writable = row.roles.includes('code') ? await opts.store.repos(row.id, 'code') : [];
      const webhooks = booleanOf(conf.webhooks);

      return new GithubIssues({
        ...base,
        repos,
        writable,
        ...(webhooks !== undefined ? { webhooks } : {}),
        clientFor: (as) => clientFor(row, github, as),
      });
    }

    if (role === 'code') {
      const conf = objectOf(row.config.code);
      const nativeAutoMerge = booleanOf(conf.nativeAutoMerge);
      const webhooks = booleanOf(conf.webhooks);
      const mergeMethod = stringOf(conf.mergeMethod);
      if (mergeMethod && !MERGE_METHODS.has(mergeMethod))
        throw new IntegrationError('invalid', `${row.name}: config.code.mergeMethod no es merge, squash ni rebase`);

      return new GithubCode({
        ...base,
        capabilities: { ...(nativeAutoMerge !== undefined ? { nativeAutoMerge } : {}), ...(webhooks !== undefined ? { webhooks } : {}) },
        ...(mergeMethod ? { mergeMethod: mergeMethod as GithubMergeMethod } : {}),
        clientFor: (as) => clientFor(row, github, as),
        // Each tick is a process: whether a repo runs CI lasts in its local state.
        rememberCi: (repo, read) => rememberedRepoCi(repo, read),
      });
    }

    throw new IntegrationError('unsupported', `${row.name}: GitHub no tiene el rol ${role}`);
  }

  // Linear's issues, for the team of the workspaces that use the
  // connection: one team per connection (a Linear organization with two
  // teams has two connections, or chooses one team for both workspaces).
  async function linearRole(row: ConnectionRow, key: string, role: RegistryRole): Promise<LinearIssues> {
    if (role !== 'issues') throw new IntegrationError('unsupported', `${row.name}: Linear no tiene el rol ${role}`);

    const teams = await opts.store.linearTeams(row.id);
    if (teams.length === 0) throw new IntegrationError('invalid', `${row.name}: ningún workspace eligió un equipo de Linear con esta conexión`);
    if (teams.length > 1)
      throw new IntegrationError('unsupported', `${row.name}: los workspaces que la usan eligieron equipos distintos; una conexión sirve a un equipo`);

    const blockedLabel = stringOf(objectOf(row.config.issues).blockedLabel);
    return new LinearIssues({
      connectionId: row.id,
      client: new LinearClient((opts.linearTransport ?? fetchTransport)(key)),
      // A Linear API key is a person's: it writes as them.
      profile: row.actor_profile ?? 'personal',
      identity: null,
      teamId: teams[0],
      ...(blockedLabel ? { blockedLabel } : {}),
      // Read again as Ajustes changes them (#1022): the connection outlives its settings.
      settings: async () => {
        const states = stateMapOf(objectOf((await opts.store.connection(row.id))?.config.issues).states);
        return states ? { states } : {};
      },
    });
  }

  function claudeRole(row: ConnectionRow, role: RegistryRole): ClaudeAgent {
    if (role !== 'agent') throw new IntegrationError('unsupported', `${row.name}: Claude no tiene el rol ${role}`);
    if (row.credential_kind !== 'subscription')
      throw new IntegrationError('unsupported', `${row.name}: Claude corre con una suscripción, no con una credencial ${row.credential_kind ?? 'sin tipo'}`);

    const account = stringOf(row.config.account);
    if (!account) throw new IntegrationError('invalid', `${row.name}: falta config.account, la cuenta de Claude`);

    const claudeConfigDir = typeof row.config.claudeConfigDir === 'string' ? row.config.claudeConfigDir : '';

    return new ClaudeAgent({ connectionId: row.id, account, claudeConfigDir, profile: row.actor_profile ?? 'service_account' });
  }

  // A Codex account (#921): its `codex login` in its CODEX_HOME
  // (`config.codexHome`), and what it runs for ronin's model names
  // (`config.models`).
  function codexRole(row: ConnectionRow, role: RegistryRole): CodexAgent {
    if (role !== 'agent') throw new IntegrationError('unsupported', `${row.name}: Codex no tiene el rol ${role}`);
    if (row.credential_kind !== 'subscription')
      throw new IntegrationError('unsupported', `${row.name}: Codex corre con una suscripción, no con una credencial ${row.credential_kind ?? 'sin tipo'}`);

    const account = stringOf(row.config.account);
    if (!account) throw new IntegrationError('invalid', `${row.name}: falta config.account, la cuenta de Codex`);

    const codexHome = typeof row.config.codexHome === 'string' ? row.config.codexHome : '';
    const models = Object.fromEntries(Object.entries(objectOf(row.config.models)).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
    // The account's list: medium and small go to its small model (#1048).
    const listed = async () => (await opts.agentModels?.('codex', account)) ?? [];

    return new CodexAgent({ connectionId: row.id, account, codexHome, models, listed, profile: row.actor_profile ?? 'service_account' });
  }

  return {
    async resolve<R extends RegistryRole>(connectionId: string, role: R): Promise<RoleIntegrations[R]> {
      if (!ROLES.has(role)) throw new IntegrationError('unsupported', `el rol ${role} no lo resuelve el registro`);

      const built = await cached(connections, connectionId, () => build(connectionId));

      return (await cached(built.roles, role, () => buildRole(built, role))) as RoleIntegrations[R];
    },
    forget(connectionId) {
      if (connectionId === undefined) connections.clear();
      else connections.delete(connectionId);
    },
    async forgetChanged() {
      const changed: string[] = [];

      for (const [id, pending] of [...connections]) {
        const built = await pending.catch(() => null);
        if (!built) continue;

        const row = await opts.store.connection(id);
        if (row && sameCredential(row, built.row)) continue;

        // Someone may have forgotten it and built it again meanwhile.
        if (connections.get(id) !== pending) continue;
        connections.delete(id);
        changed.push(id);
      }

      return changed;
    },
  };
}

function sameCredential(a: ConnectionRow, b: ConnectionRow): boolean {
  return a.credential_sealed === b.credential_sealed && a.credential_kind === b.credential_kind && Boolean(a.disabled_at) === Boolean(b.disabled_at);
}

function siteOf(row: ConnectionRow): string {
  return stringOf(row.config.site) ?? '';
}

function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : typeof value === 'number' ? String(value) : undefined;
}

function booleanOf(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function stringsOf(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : undefined;
}

function objectOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// The registry over ronin's database: its connections, and the people's
// tokens from the accounts they connected in «Mis cuentas».
export function dbConnectionRegistry(db: Db, opts: Partial<RegistryOptions>): ConnectionRegistry {
  return createConnectionRegistry({
    store: dbConnectionStore(db),
    personTokens: connectedTokens(db, opts.credentialSecret ?? ''),
    agentModels: async (integration, account) => {
      const row = await db.selectFrom('agent_models').select('models').where('integration', '=', integration).where('account', '=', account).executeTakeFirst();

      return Array.isArray(row?.models) ? (row.models as AgentModel[]) : [];
    },
    ...opts,
  });
}

let shared: ConnectionRegistry | undefined;

// The process's registry, over getDb(), with RONIN_CONNECTIONS_KEY to open
// the connections' credentials and the people's tokens.
export function connectionRegistry(): ConnectionRegistry {
  if (shared) return shared;

  const db = getDb();

  shared = dbConnectionRegistry(db, {
    credentialSecret: config.connectionsKey,
    // The same installation tokens the process works with (boot.ts).
    installations: installationTokens,
    githubUrl: config.githubApiUrl,
  });

  return shared;
}

// The process's connections whose credential changed since they were built:
// the next resolve builds them again. Nothing to do before the first one.
export async function forgetChangedConnections(): Promise<string[]> {
  return shared ? shared.forgetChanged() : [];
}

// That connection's adapter for that role, through the process's registry.
export async function resolveIntegration<R extends RegistryRole>(connectionId: string, role: R): Promise<RoleIntegrations[R]> {
  return connectionRegistry().resolve(connectionId, role);
}

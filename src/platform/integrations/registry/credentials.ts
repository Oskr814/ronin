import { sql } from 'kysely';
import { REQUIRED_LEVELS } from '@platform/config/levels.js';
import { agentAccountOf } from '@platform/config/repos-store.js';
import { staleLevelsOf, type StaleLevel } from '@platform/agents/stale-levels.js';
import { seal, unseal } from '@platform/crypto/sealed.js';
import type { Kysely } from 'kysely';
import type { Database } from '@platform/db/schema.js';
import { CONNECTION_CREDENTIAL_PURPOSE } from './purpose.js';
import {
  appConfigOf,
  appSecretsOf,
  botEmail,
  botLogin,
  installationTokens,
  sealableSecrets,
  type AppConfig,
  type AppSecrets,
} from '@platform/integrations/github/app.js';

// The integrations of a workspace, by role (#501, docs/INTEGRATIONS.md §4,
// the plan of 15 Nov): one for issues, one for code and at least one agent,
// each a connection with its credential sealed in the database under
// RONIN_CONNECTIONS_KEY, the only one that stays in .env. What today lives
// elsewhere moves in once (migrateCredentials): the GitHub token from .env,
// the Claude tokens from claude_account_tokens. Issues isn't set by the
// import: someone chooses it (useGithubIssues, and Linear or JIRA later).
// Until all three are there, ronin takes no work in the workspace
// (readiness, the tick).

// `levels` (#1137): its default agent's account hasn't said which of its models is Rápido, Equilibrado or Avanzado.
export type Missing = 'key' | 'code' | 'issues' | 'agent' | 'levels';

export interface Readiness {
  ready: boolean;
  // In the order they're set up: the key, code, issues, an agent.
  missing: Missing[];
}

export type Querier = Kysely<Database>;

// Who set the code connection's token in personal mode (#503): the dev's gh.
export const PERSONAL_TOKEN_SOURCE = 'gh auth token (modo personal)';

const SOURCE = 'integrations';

// An event of the model (domains/model/work/events.ts writes the same row), for a
// credential: who and when, never the value.
async function credentialEvent(trx: Querier, connectionId: string, kind: string, by: string): Promise<void> {
  await trx
    .insertInto('events')
    .values({ source: SOURCE, connection_id: connectionId, entity_type: 'connection', entity_id: connectionId, kind, payload: JSON.stringify({ by }) })
    .execute();
}

export const openCredential = (sealed: string | null, key: string): string | null =>
  sealed && key ? unseal(sealed, key, CONNECTION_CREDENTIAL_PURPOSE) : null;

const WORKSPACE_FIELDS = [
  'workspaces.id',
  'workspaces.slug',
  'workspaces.name',
  'workspaces.issues_connection_id',
  'workspaces.code_connection_id',
  'workspaces.issues_scope',
  'workspaces.default_agent_connection_id',
] as const;

// The workspace a repo's project is in; without a repo, the only one there
// is (onlyWorkspace).
export async function workspaceOf(db: Querier, repo?: string) {
  if (!repo) return onlyWorkspace(db);
  return db
    .selectFrom('workspaces')
    .select(WORKSPACE_FIELDS)
    .innerJoin('projects', 'projects.workspace_id', 'workspaces.id')
    .where('projects.repo', '=', repo)
    .executeTakeFirst();
}

// A workspace by its slug (#501, workspaces), or by one it had before
// (#662: a slug can change); without one, the only one there is
// (onlyWorkspace). The workspace comes with the slug it has now.
export async function workspaceBySlug(db: Querier, slug?: string | null) {
  if (!slug) return onlyWorkspace(db);
  const found = await db.selectFrom('workspaces').select(WORKSPACE_FIELDS).where('workspaces.slug', '=', slug).executeTakeFirst();
  if (found) return found;

  return db
    .selectFrom('workspaces')
    .innerJoin('workspace_slug_aliases', 'workspace_slug_aliases.workspace_id', 'workspaces.id')
    .select(WORKSPACE_FIELDS)
    .where('workspace_slug_aliases.slug', '=', slug)
    .executeTakeFirst();
}

// Why there's no workspace to act on: the one named isn't there, or none
// was named and there isn't exactly one.
export const missingWorkspace = (slug?: string | null): string =>
  slug ? `no hay un workspace ${slug}` : 'falta decir en qué workspace: hay más de uno, o todavía ninguno (el primero se crea en Ajustes → Workspaces)';

// No workspace is special (#662): where none is named, the installation's
// single workspace stands for it. With none yet, or with several, there's
// none to take, and whoever asked has to name it.
async function onlyWorkspace(db: Querier) {
  const found = await db.selectFrom('workspaces').select(WORKSPACE_FIELDS).orderBy('workspaces.id').limit(2).execute();

  return found.length === 1 ? found[0] : undefined;
}

// The installation's GitHub connection, the one the import makes and the
// workspaces share for their code (and, if chosen, their issues). In
// personal mode it carries the dev's `gh auth token`.
export async function githubConnection(db: Querier) {
  return (
    (await db
      .selectFrom('connections')
      .selectAll()
      .where('integration', '=', 'github')
      .where('disabled_at', 'is', null)
      .where(sql<boolean>`'code' = any(roles)`)
      .orderBy('id')
      .executeTakeFirst()) ?? null
  );
}

export async function connectionRow(db: Querier, id: string | null) {
  if (!id) return null;
  return (await db.selectFrom('connections').selectAll().where('id', '=', id).where('disabled_at', 'is', null).executeTakeFirst()) ?? null;
}

// What a workspace still needs before ronin works in it. Its code and its
// agents count once their credential opens with the key; issues, once
// chosen, and Linear's also with its key opening and a team of its
// (#501, B6c); JIRA's with its credential and a project of its.
// A repo without a workspace yet (the import hasn't run) needs everything.
export async function readiness(db: Querier, key: string, repo?: string): Promise<Readiness> {
  return readinessOf(db, key, await workspaceOf(db, repo));
}

// The same, of a workspace by its slug (#501, workspaces).
export async function readinessBySlug(db: Querier, key: string, slug?: string | null): Promise<Readiness> {
  return readinessOf(db, key, await workspaceBySlug(db, slug));
}

async function readinessOf(
  db: Querier,
  key: string,
  workspace:
    | {
        id: string;
        code_connection_id: string | null;
        issues_connection_id: string | null;
        issues_scope?: unknown;
        default_agent_connection_id?: string | null;
      }
    | undefined,
): Promise<Readiness> {
  const missing: Missing[] = [];
  if (!key) missing.push('key');

  const code = await connectionRow(db, workspace?.code_connection_id ?? null);
  if (!code || !openCredential(code.credential_sealed, key)) missing.push('code');
  const issues = await connectionRow(db, workspace?.issues_connection_id ?? null);
  if (
    !issues ||
    (issues.integration === 'linear' && !linearReady(issues, key, workspace?.issues_scope)) ||
    (issues.integration === 'jira' && !jiraReady(issues, key, workspace?.issues_scope))
  )
    missing.push('issues');

  const agents = workspace
    ? await db
        .selectFrom('workspace_agents')
        .innerJoin('connections', 'connections.id', 'workspace_agents.connection_id')
        .select(['connections.credential_sealed', 'connections.integration'])
        .where('workspace_agents.workspace_id', '=', workspace.id)
        .where('connections.disabled_at', 'is', null)
        .execute()
    : [];
  // A Codex account's login is its CODEX_HOME's (#921), not a sealed
  // credential: a run without it says so (unauthorized).
  if (!agents.some((a) => a.integration === 'codex' || openCredential(a.credential_sealed, key))) missing.push('agent');
  else if (await levelsMissing(db, workspace?.default_agent_connection_id ?? null)) missing.push('levels');

  return { ready: missing.length === 0, missing };
}

// Its default agent's account without a model for one of the required
// levels (#1137): Ultra isn't one, it runs as Avanzado.
async function levelsMissing(db: Querier, connectionId: string | null): Promise<boolean> {
  const agent = await connectionRow(db, connectionId);
  if (!agent) return false;

  const mapped = await db
    .selectFrom('agent_levels')
    .select('level')
    .where('integration', '=', agent.integration)
    .where('account', '=', agentAccountOf(agent.integration, agent.config))
    .execute();

  return REQUIRED_LEVELS.some((level) => !mapped.some((m) => m.level === level));
}

// A Linear connection takes work once its key opens and the workspace chose
// one of its teams.
function linearReady(row: { id: string; credential_sealed: string | null }, key: string, scope: unknown): boolean {
  const linear = (scope as { linear?: { connectionId?: unknown; teamId?: unknown } } | null)?.linear;
  return Boolean(openCredential(row.credential_sealed, key)) && linear?.connectionId === row.id && typeof linear.teamId === 'string';
}

// A JIRA connection, the same: its credential opens and the workspace chose
// one of its projects.
function jiraReady(row: { id: string; credential_sealed: string | null }, key: string, scope: unknown): boolean {
  const jira = (scope as { jira?: { connectionId?: unknown; projectKey?: unknown } } | null)?.jira;
  return Boolean(openCredential(row.credential_sealed, key)) && jira?.connectionId === row.id && typeof jira.projectKey === 'string';
}

export interface WorkspaceReadiness extends Readiness {
  slug: string;
  name: string;
  repos: string[];
  // The levels of its default agent whose model the account no longer has (#1137): their tasks wait.
  waiting: StaleLevel[];
}

// Each workspace with repos, and what it still needs (#501, workspaces): the
// dashboard's notice says which one takes no work. One without repos has
// nothing to work on, and isn't here. `repos`: only the workspaces of these.
export async function workspacesReadiness(db: Querier, key: string, repos?: string[]): Promise<WorkspaceReadiness[]> {
  const projects = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .select([...WORKSPACE_FIELDS, 'projects.repo'])
    .orderBy('workspaces.id')
    .orderBy('projects.repo')
    .execute();

  const bySlug = new Map<string, { workspace: (typeof projects)[number]; repos: string[] }>();
  for (const p of projects) {
    if (repos && !repos.includes(p.repo)) continue;
    const entry = bySlug.get(p.slug) ?? { workspace: p, repos: [] };
    entry.repos.push(p.repo);
    bySlug.set(p.slug, entry);
  }

  return Promise.all(
    [...bySlug.values()].map(async ({ workspace, repos }) => ({
      slug: workspace.slug,
      name: workspace.name,
      repos,
      ...(await readinessOf(db, key, workspace)),
      waiting: await staleLevelsOf(db, workspace.default_agent_connection_id),
    })),
  );
}

// A connection's credential, sealed under the key. `by`: who gave it (a
// login), or what moved it here.
export async function setConnectionCredential(db: Querier, connectionId: string, value: string, key: string, by: string): Promise<void> {
  if (!key) throw new Error('falta RONIN_CONNECTIONS_KEY para guardar la credencial');

  await db.transaction().execute(async (trx) => {
    await trx
      .updateTable('connections')
      .set({ credential_sealed: seal(value, key, CONNECTION_CREDENTIAL_PURPOSE) })
      .where('id', '=', connectionId)
      .execute();
    await credentialEvent(trx, connectionId, 'connection.credential_set', by);
  });
}

export async function removeConnectionCredential(db: Querier, connectionId: string, by: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx.updateTable('connections').set({ credential_sealed: null }).where('id', '=', connectionId).execute();
    await credentialEvent(trx, connectionId, 'connection.credential_removed', by);
  });
}

// The Claude account's connection (one per account, model/bootstrap.ts).
export async function claudeConnectionOf(db: Querier, account: string): Promise<{ id: string; credential_sealed: string | null } | null> {
  const row = await db
    .selectFrom('connections')
    .select(['id', 'credential_sealed'])
    .where('integration', '=', 'claude')
    .where(sql<string>`config->>'account'`, '=', account)
    .orderBy('id')
    .executeTakeFirst();
  return row ?? null;
}

// The GitHub token the installation works with: its GitHub connection's,
// opened (every workspace shares it for its code).
// The token ronin works with on GitHub: the code connection's, or — with
// ronin's GitHub App (#610) — its installation's, minted again before it
// runs out.
export async function codeCredential(db: Querier, key: string): Promise<string | null> {
  const github = await githubConnection(db);
  if (!github) return null;
  const opened = openCredential(github.credential_sealed, key);
  if (!opened || github.credential_kind !== 'app') return opened;

  const secrets = appSecretsOf(opened);
  const app = appConfigOf(github.config);
  if (!secrets || !app) return null;
  return installationTokens.token(github.id, app, secrets.privateKey);
}

// Who ronin is on GitHub when its code connection is a GitHub App (#610):
// the App's bot, the address of its commits and the secret its webhooks are
// signed with. Null with a token: the account is the token's.
export async function codeApp(db: Querier, key: string): Promise<{ login: string; email: string; webhookSecret: string | null } | null> {
  const github = await githubConnection(db);
  if (!github || github.credential_kind !== 'app') return null;
  const app = appConfigOf(github.config);
  if (!app) return null;
  const secrets = appSecretsOf(openCredential(github.credential_sealed, key) ?? '');
  return { login: botLogin(app.slug), email: botEmail(app.slug, app.botId), webhookSecret: secrets?.webhookSecret ?? null };
}

// A token for the code connection: a GitHub App's (#610) goes back to
// being a token's, a service account's, without its App.
// `login`: whose the token is, when known: ronin's login in the repos of
// this connection's workspaces (#688, identities.ts).
export async function setGithubToken(db: Querier, connectionId: string, token: string, key: string, by: string, login?: string): Promise<void> {
  const row = await db.selectFrom('connections').select(['credential_kind', 'config']).where('id', '=', connectionId).executeTakeFirstOrThrow();
  if (row.credential_kind === 'app' || login) {
    const { app: _app, login: _login, userId: _userId, ...rest } = row.config;
    const keep = row.credential_kind === 'app' ? rest : { ...row.config };
    await db
      .updateTable('connections')
      .set({ credential_kind: 'token', actor_profile: 'service_account', config: JSON.stringify({ ...keep, ...(login ? { login } : {}) }) })
      .where('id', '=', connectionId)
      .execute();
  }
  await setConnectionCredential(db, connectionId, token, key, by);
}

// The code connection without its credential (#610): neither the App nor a
// token, to choose again. What could bring the old one back at the next
// start goes too (the .env variable it came from, `tokenEnv`).
export async function clearGithubCredential(db: Querier, connectionId: string, by: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const row = await trx.selectFrom('connections').select('config').where('id', '=', connectionId).executeTakeFirstOrThrow();
    const { app: _app, pendingApp: _pending, login: _login, userId: _userId, tokenEnv: _tokenEnv, ...rest } = row.config;
    await trx
      .updateTable('connections')
      .set({ credential_kind: 'token', actor_profile: 'service_account', credential_sealed: null, config: JSON.stringify(rest) })
      .where('id', '=', connectionId)
      .execute();
    await credentialEvent(trx, connectionId, 'connection.credential_removed', by);
  });
}

// The code connection becomes ronin's GitHub App (#610): which App and
// installation in its config, its secrets sealed. The token it had goes.
export async function setGithubApp(db: Querier, connectionId: string, app: AppConfig, secrets: AppSecrets, key: string, by: string): Promise<void> {
  if (!key) throw new Error('falta RONIN_CONNECTIONS_KEY para guardar la credencial');
  const sealed = seal(sealableSecrets(secrets), key, CONNECTION_CREDENTIAL_PURPOSE);

  await db.transaction().execute(async (trx) => {
    const row = await trx.selectFrom('connections').select('config').where('id', '=', connectionId).executeTakeFirstOrThrow();
    const { tokenEnv: _tokenEnv, login: _login, userId: _userId, ...rest } = row.config;
    await trx
      .updateTable('connections')
      .set({
        credential_kind: 'app',
        actor_profile: 'app',
        credential_sealed: sealed,
        config: JSON.stringify({ ...rest, app, login: botLogin(app.slug), ...(app.botId ? { userId: app.botId } : {}) }),
      })
      .where('id', '=', connectionId)
      .execute();
    await credentialEvent(trx, connectionId, 'connection.credential_set', by);
  });
}

export interface CredentialSources {
  key: string;
  // Where config.tokenEnv is read.
  env: Record<string, string | undefined>;
  // Who the events name as having set the GitHub token: `.env (<var>)` if
  // not; in personal mode, the dev's gh, which local.sh hands the container.
  envSource?: string;
  // What claude_account_tokens was sealed with: the dashboard's session secret.
  sessionSecret: string;
  claudeTokenPurpose: string;
}

// Once, what lives elsewhere today, into the connections: the GitHub token
// that config.tokenEnv names, each Linear key that config.apiKeyEnv names,
// and each account's Claude token. Only into a
// connection that has none yet, so a credential set since is never
// overwritten; what's left where it was isn't read again. Without the key,
// nothing moves. Says what moved.
export async function migrateCredentials(db: Querier, from: CredentialSources): Promise<string[]> {
  if (!from.key) return [];
  const moved: string[] = [];

  const github = await db
    .selectFrom('connections')
    .select(['id', 'name', 'config'])
    .where('integration', '=', 'github')
    .where('credential_kind', '=', 'token')
    .where('credential_sealed', 'is', null)
    .execute();
  for (const row of github) {
    const name = typeof row.config.tokenEnv === 'string' ? row.config.tokenEnv : null;
    const token = name ? from.env[name] : undefined;
    if (!token) continue;
    await setConnectionCredential(db, row.id, token, from.key, from.envSource ?? `.env (${name})`);
    moved.push(row.name);
  }

  // Each Linear key repos.json names (`linear.apiKeyEnv`), from .env.
  const linear = await db
    .selectFrom('connections')
    .select(['id', 'name', 'config'])
    .where('integration', '=', 'linear')
    .where('credential_kind', '=', 'api_key')
    .where('credential_sealed', 'is', null)
    .execute();
  for (const row of linear) {
    const name = typeof row.config.apiKeyEnv === 'string' ? row.config.apiKeyEnv : null;
    const value = name ? from.env[name] : undefined;
    if (!value) continue;
    await setConnectionCredential(db, row.id, value, from.key, `.env (${name})`);
    moved.push(row.name);
  }

  const claude = await db
    .selectFrom('connections')
    .select(['id', 'name', 'config'])
    .where('integration', '=', 'claude')
    .where('credential_sealed', 'is', null)
    .execute();
  for (const row of claude) {
    const account = typeof row.config.account === 'string' ? row.config.account : null;
    if (!account || !from.sessionSecret) continue;
    const old = await db.selectFrom('claude_account_tokens').select('token').where('account', '=', account).executeTakeFirst();
    const token = old ? unseal(old.token, from.sessionSecret, from.claudeTokenPurpose) : null;
    if (!token) continue;
    await setConnectionCredential(db, row.id, token, from.key, 'claude_account_tokens');
    moved.push(row.name);
  }

  return moved;
}

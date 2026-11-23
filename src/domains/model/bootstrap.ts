import { sql } from 'kysely';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { ActorProfile, IntegrationRole } from '@platform/db/schema.js';
import { changedFields, type Recorder } from './recorder.js';

// What the model needs before any work (#501, §3–§5), from what the
// installation has: its connections — GitHub for code (and, once chosen,
// issues), one per Linear key its repos name, one per Claude account — the
// configuration of each repo's project, the people (users with their GitHub
// account) and the portal's requests. The workspaces and their projects
// are made by hand (#662): nothing here creates one.
// Idempotent: each thing is found by what it is, and only what changed is
// written.
//
// No credential is copied here: `config` says where the credential lived
// before (an env var, a Claude account), and migrateCredentials
// (platform/integrations/registry/credentials.ts) seals it into the
// connection once.

export interface ClaudeAccount {
  name: string;
  claudeConfigDir: string;
  // The repos that use it.
  repos?: string[];
}

export interface BootstrapInput {
  repos: RepoEntry[];
  // The repo being imported: its workspace gets the people (#662).
  repo?: string;
  roninLogin: string;
  // The installation's admins (DASHBOARD_ADMINS): the workspace's too.
  admins: string[];
  // Every other person seen: assignees, who gave an order (commands).
  people: string[];
  accounts: ClaudeAccount[];
  // Whether ronin's GitHub App is set (only for the agents' read token).
  githubApp: boolean;
  // Personal mode (#503): the token is the dev's, not ronin's own account.
  personal?: boolean;
}

export interface Bootstrapped {
  // The workspace of the repo being imported; null when it isn't in one.
  workspaceId: string | null;
  githubId: string;
  linearByEnv: Map<string, string>;
  agentByAccount: Map<string, string>;
  projectByRepo: Map<string, string>;
  // The workspace each repo's project is in (#501, workspaces).
  workspaceByRepo: Map<string, string>;
  userByLogin: Map<string, string>;
}

interface ConnectionSpec {
  key: string;
  integration: string;
  name: string;
  roles: IntegrationRole[];
  actor_profile: ActorProfile | null;
  credential_kind: string | null;
  config: Record<string, unknown>;
  // The credential is set from Ajustes, not by the import (#610): once the
  // connection exists, the import only keeps its name, its roles and its
  // key; its kind (a token or a GitHub App), its actor and its config stay.
  credentialFromAjustes?: boolean;
}

// The Linear connection whose key is `env` because Ajustes made it
// (LINEAR_API_KEY_CONNECTION_<id>, platform/linear/key-env.ts), if it's there.
async function ajustesLinear(rec: Recorder, env: string): Promise<string | null> {
  const id = /^LINEAR_API_KEY_CONNECTION_(\d+)$/.exec(env)?.[1];
  if (!id) return null;

  const row = await rec.trx.selectFrom('connections').select('id').where('id', '=', id).where('integration', '=', 'linear').executeTakeFirst();
  return row?.id ?? null;
}

// Found by the key the import gives it (config.importKey): a connection has
// no natural key of its own.
async function upsertConnection(rec: Recorder, spec: ConnectionSpec): Promise<string> {
  const config = { importKey: spec.key, ...spec.config };
  const want = { name: spec.name, roles: spec.roles, actor_profile: spec.actor_profile, credential_kind: spec.credential_kind, config };

  const row = await rec.trx
    .selectFrom('connections')
    .selectAll()
    .where('integration', '=', spec.integration)
    .where(sql<string>`config->>'importKey'`, '=', spec.key)
    .executeTakeFirst();

  if (!row) {
    const { id } = await rec.trx
      .insertInto('connections')
      .values({ integration: spec.integration, ...want, config: JSON.stringify(config) })
      .returning('id')
      .executeTakeFirstOrThrow();

    rec.count('connections', 'created');
    await rec.event('connection', id, 'connection.imported', { integration: spec.integration, name: spec.name, roles: spec.roles });

    return id;
  }

  if (spec.credentialFromAjustes) {
    const kept = row.config as Record<string, unknown>;
    if (row.credential_kind === 'app') want.actor_profile = row.actor_profile;
    want.credential_kind = row.credential_kind;
    want.config = {
      ...kept,
      importKey: spec.key,
      // What the import still says, where Ajustes said nothing.
      ...Object.fromEntries(
        Object.entries(spec.config).filter(([k]) => k === 'readTokenApp' || (k === 'login' && row.credential_kind !== 'app' && !kept.login)),
      ),
    };
  }
  const diff = changedFields(want, row);
  if (!diff) {
    rec.count('connections', 'unchanged');
    return row.id;
  }

  await rec.trx
    .updateTable('connections')
    .set({ ...want, config: JSON.stringify(want.config) })
    .where('id', '=', row.id)
    .execute();

  rec.count('connections', 'updated');
  await rec.event('connection', row.id, 'connection.updated', { fields: Object.keys(diff.expected) });

  return row.id;
}

// A connection for the Linear linkbacks of a repo without a Linear key in
// its configuration: Linear's bot comments on GitHub all the same (platform/linear/linear.ts).
export async function linkbackConnection(rec: Recorder): Promise<string> {
  return upsertConnection(rec, {
    key: 'linear:linkback',
    integration: 'linear',
    name: 'Linear · solo enlaces',
    roles: ['issues'],
    actor_profile: null,
    credential_kind: null,
    config: {},
  });
}

async function upsertUser(rec: Recorder, login: string): Promise<string> {
  const found = await rec.trx
    .selectFrom('identity_accounts')
    .select('user_id')
    .where('integration', '=', 'github')
    .where('site', '=', '')
    .where('external_id', '=', login)
    .executeTakeFirst();

  if (found) {
    rec.count('users', 'unchanged');
    return found.user_id;
  }

  const { id } = await rec.trx.insertInto('users').values({ name: login }).returning('id').executeTakeFirstOrThrow();

  // The login is the account's id here: commands and DASHBOARD_ADMINS only
  // have logins. A renamed account would be a new person until the GitHub
  // login links accounts by their numeric id (§5).
  await rec.trx.insertInto('identity_accounts').values({ user_id: id, integration: 'github', site: '', external_id: login, login }).execute();
  rec.count('users', 'created');
  rec.count('identity_accounts', 'created');
  await rec.event('user', id, 'user.imported', { integration: 'github', login });

  return id;
}

// The installation's own connections, before any repo or workspace: its
// GitHub (ronin's account, or the dev's token in personal mode) and one per
// Claude account. The API makes them when it starts (installation.ts), so
// the first workspace, created by hand, has them to use.
export async function installationConnections(
  rec: Recorder,
  input: Pick<BootstrapInput, 'roninLogin' | 'accounts' | 'githubApp' | 'personal'>,
): Promise<{ githubId: string; agentByAccount: Map<string, string> }> {
  const githubId = await upsertConnection(rec, {
    key: 'github',
    integration: 'github',
    name: 'GitHub',
    roles: ['issues', 'code'],
    // ronin writes with the PAT of its own account, or in personal mode with
    // the dev's token; the App, when there is one, only gives the agents a
    // read token (github/read-token.ts).
    actor_profile: input.personal ? 'personal' : 'service_account',
    credential_kind: 'token',
    config: { tokenEnv: 'RONIN_GITHUB_TOKEN', login: input.roninLogin, ...(input.githubApp ? { readTokenApp: true } : {}) },
    credentialFromAjustes: true,
  });

  const agentByAccount = new Map<string, string>();
  for (const account of [...input.accounts].sort((a, b) => a.name.localeCompare(b.name))) {
    agentByAccount.set(
      account.name,
      await upsertConnection(rec, {
        key: `claude:${account.name}`,
        integration: 'claude',
        name: `Claude · ${account.name}`,
        roles: ['agent'],
        actor_profile: null,
        credential_kind: 'subscription',
        config: { account: account.name, claudeConfigDir: account.claudeConfigDir },
      }),
    );
  }

  return { githubId, agentByAccount };
}

export async function bootstrap(rec: Recorder, input: BootstrapInput): Promise<Bootstrapped> {
  const { githubId, agentByAccount } = await installationConnections(rec, input);

  const linearByEnv = new Map<string, string>();
  for (const env of [...new Set(input.repos.flatMap((r) => (r.linear ? [r.linear.apiKeyEnv] : [])))].sort()) {
    // The key of a connection made in Ajustes, that a workspace's repos read
    // (linearKeyEnv): that connection, not a new one named after it.
    const own = await ajustesLinear(rec, env);
    if (own) {
      linearByEnv.set(env, own);
      continue;
    }

    linearByEnv.set(
      env,
      await upsertConnection(rec, {
        key: `linear:${env}`,
        integration: 'linear',
        name: `Linear · ${env}`,
        roles: ['issues'],
        actor_profile: 'personal',
        credential_kind: 'api_key',
        config: { apiKeyEnv: env },
      }),
    );
  }

  // The workspaces are made by hand (#662), never here: each repo's project
  // is already in one (Ajustes → Workspaces, model/workspaces.ts's addRepo),
  // with its agents and its integrations, which only someone changes. A repo
  // without a project isn't in ronin, and is left out.
  const projectByRepo = new Map<string, string>();
  const workspaceByRepo = new Map<string, string>();
  for (const entry of input.repos) {
    // The entry as it is: it names env vars, never their values.
    const config = entry as unknown as Record<string, unknown>;

    const row = await rec.trx.selectFrom('projects').select(['id', 'config', 'workspace_id']).where('repo', '=', entry.productRepo).executeTakeFirst();
    if (!row) continue;
    workspaceByRepo.set(entry.productRepo, row.workspace_id);
    projectByRepo.set(entry.productRepo, row.id);

    if (changedFields({ config }, row)) {
      await rec.trx
        .updateTable('projects')
        .set({ config: JSON.stringify(config) })
        .where('id', '=', row.id)
        .execute();

      rec.count('projects', 'updated');
      await rec.event('project', row.id, 'project.updated', { repo: entry.productRepo });
    } else rec.count('projects', 'unchanged');
  }

  // The people go to the workspace of the repo being imported: the ones
  // seen there, and the admins.
  const workspaceId = (input.repo ? workspaceByRepo.get(input.repo) : workspaceByRepo.values().next().value) ?? null;

  // In personal mode the account is the dev's, a person like any other.
  const ronin = input.personal ? '' : input.roninLogin.toLowerCase();
  const admins = new Set(input.admins.map((a) => a.toLowerCase()).filter((a) => a !== ronin));
  const logins = [...new Set([...admins, ...input.people.map((p) => p.toLowerCase())])].filter((l) => l && l !== ronin).sort();
  const userByLogin = new Map<string, string>();
  for (const login of logins) {
    const userId = await upsertUser(rec, login);
    userByLogin.set(login, userId);
    if (!workspaceId) continue;

    const role = admins.has(login) ? ('admin' as const) : ('member' as const);
    const member = await rec.trx
      .selectFrom('workspace_members')
      .select('role')
      .where('workspace_id', '=', workspaceId)
      .where('user_id', '=', userId)
      .executeTakeFirst();

    if (!member) {
      await rec.trx.insertInto('workspace_members').values({ workspace_id: workspaceId, user_id: userId, role }).execute();
      rec.count('workspace_members', 'created');
      await rec.event('user', userId, 'member.added', { workspaceId, role });
    } else if (member.role !== role) {
      await rec.trx.updateTable('workspace_members').set({ role }).where('workspace_id', '=', workspaceId).where('user_id', '=', userId).execute();
      rec.count('workspace_members', 'updated');
      await rec.event('user', userId, 'member.role_changed', { workspaceId, from: member.role, to: role });
    } else rec.count('workspace_members', 'unchanged');
  }

  return { workspaceId, githubId, linearByEnv, agentByAccount, projectByRepo, workspaceByRepo, userByLogin };
}

// What of a portal request's document goes to the model: everything but a
// dev's sealed token (devDecision.token, portal/dev-decision.ts).
export function requestData(data: Record<string, unknown>): Record<string, unknown> {
  const { devDecision, ...rest } = data;
  if (!devDecision || typeof devDecision !== 'object') return rest;

  const { token: _token, ...decision } = devDecision as Record<string, unknown>;

  return { ...rest, devDecision: decision };
}

// The portal's requests of a repo, as the model's (legacy_portal_number).
// Returns request number → its id.
export async function importRequests(rec: Recorder, workspaceId: string, projectId: string, repo: string): Promise<Map<number, string>> {
  const rows = await rec.trx
    .selectFrom('portal_requests')
    .leftJoin('portal_users', 'portal_users.id', 'portal_requests.user_id')
    .select([
      'portal_requests.number',
      'portal_requests.user_id',
      'portal_requests.status',
      'portal_requests.data',
      'portal_requests.created_at',
      'portal_requests.updated_at',
      'portal_users.data as user_data',
    ])
    .where('portal_requests.repo', '=', repo)
    .orderBy('portal_requests.number')
    .execute();

  const ids = new Map<number, string>();
  for (const r of rows) {
    const data = requestData((r.data ?? {}) as Record<string, unknown>);
    const userName = (r.user_data as { name?: unknown } | null)?.name;
    const want = {
      project_id: projectId,
      requester_id: r.user_id,
      requester_name: typeof userName === 'string' && userName ? userName : null,
      title: typeof data.title === 'string' && data.title ? data.title : `P-${r.number}`,
      state: r.status,
      data,
    };

    const have = await rec.trx
      .selectFrom('requests')
      .select(['id', 'project_id', 'requester_id', 'requester_name', 'title', 'state', 'data'])
      .where('legacy_portal_number', '=', r.number)
      .executeTakeFirst();

    if (!have) {
      const { id } = await rec.trx
        .insertInto('requests')
        .values({
          workspace_id: workspaceId,
          channel: 'portal',
          legacy_portal_number: r.number,
          ...want,
          data: JSON.stringify(data),
          created_at: r.created_at.toISOString(),
          updated_at: r.updated_at.toISOString(),
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      rec.count('requests', 'created');
      await rec.event('request', id, 'request.imported', { portal: r.number, state: r.status });
      ids.set(r.number, id);
      continue;
    }

    ids.set(r.number, have.id);
    const diff = changedFields(want, have);
    if (!diff) {
      rec.count('requests', 'unchanged');
      continue;
    }

    await rec.trx
      .updateTable('requests')
      .set({ ...want, data: JSON.stringify(data), updated_at: r.updated_at.toISOString() })
      .where('id', '=', have.id)
      .execute();

    rec.count('requests', 'updated');

    await rec.event('request', have.id, diff.expected.state !== undefined ? 'request.state_changed' : 'request.updated', {
      portal: r.number,
      fields: Object.keys(diff.expected),
      ...(diff.expected.state !== undefined ? { from: diff.found.state, to: want.state } : {}),
    });
  }

  return ids;
}

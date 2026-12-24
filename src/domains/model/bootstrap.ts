import { sql } from 'kysely';
import type { ActorProfile, IntegrationRole } from '@platform/db/schema.js';
import { changedFields, type Recorder } from './recorder.js';
import type { ClaudeAccount } from './types.js';

// The installation's own connections in the model (#501, §3–§5): GitHub for
// code (and, once chosen, issues) and one per Claude account, made when the
// API starts (installation.ts). The workspaces, their projects and the
// rest of their connections are made by hand (#662), in Ajustes.
// Idempotent: each one is found by its key, and only what changed is
// written.
//
// No credential is copied here: `config` says where the credential lived
// before (an env var, a Claude account), and migrateCredentials
// (platform/integrations/registry/credentials.ts) seals it into the
// connection once.

export interface InstallationInput {
  roninLogin: string;
  accounts: ClaudeAccount[];
  // Whether ronin's GitHub App is set (only for the agents' read token).
  githubApp: boolean;
  // Personal mode (#503): the token is the dev's, not ronin's own account.
  personal?: boolean;
}

interface ConnectionSpec {
  key: string;
  integration: string;
  name: string;
  roles: IntegrationRole[];
  actor_profile: ActorProfile | null;
  credential_kind: string | null;
  config: Record<string, unknown>;
  // The credential is set from Ajustes (#610): once the connection exists,
  // only its name, its roles and its key are kept here; its kind (a token
  // or a GitHub App), its actor and its config stay.
  credentialFromAjustes?: boolean;
}

// Found by the key it was made with (config.importKey, as the import named
// it): a connection has no natural key of its own.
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
    if (row.credential_kind === 'app' || row.credential_sealed) want.actor_profile = row.actor_profile;
    want.credential_kind = row.credential_kind;
    want.config = {
      ...kept,
      importKey: spec.key,
      // What this still says, where Ajustes said nothing.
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

// The installation's own connections, before any repo or workspace: its
// GitHub (ronin's account, or the dev's token in personal mode) and one per
// Claude account. The API makes them when it starts (installation.ts), so
// the first workspace, created by hand, has them to use.
export async function installationConnections(rec: Recorder, input: InstallationInput): Promise<{ githubId: string; agentByAccount: Map<string, string> }> {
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

import { sql } from 'kysely';
import { log } from '@platform/logger.js';
import { appConfigOf, appSecretsOf, botEmail, botLogin, installationTokens } from '@platform/integrations/github/app.js';
import { githubConnection, openCredential, type Querier } from './credentials.js';

// Who ronin is on GitHub in each repo (#688): each workspace configures its
// GitHub, its App or its token, so the token and the login depend on the
// repo's workspace. Here, by repo, for the repos whose workspace has a
// connection of its own — not the installation's default one, which
// config.githubToken and config.githubLogin already are (registry/boot.ts).
//
// Read synchronously: config's getters (platform/config/config.ts) ask it
// for the active repo (agents/repo-context.ts), so everything that reads
// config.githubToken in a repo's context goes with that repo's. It's loaded
// at start and every minute (watchGithubToken); an App's installation token
// is minted again here before it runs out.

export interface RepoIdentity {
  connectionId: string;
  token: string;
  login: string;
  // With an App: its bot's commit address and the secret its webhooks are signed with.
  app?: { email: string; webhookSecret: string | null };
}

let byRepo = new Map<string, RepoIdentity>();
// Every App's webhook secret, the default's included: a delivery is good with any of them.
let secrets: string[] = [];
// The default connection's App bot, when it's an App: who the commits of
// the repos without a GitHub of their own go as.
let defaultBot: CommitIdentity | null = null;

export interface CommitIdentity {
  name: string;
  email: string;
}

export function identityOf(repo: string | null | undefined): RepoIdentity | null {
  return repo ? (byRepo.get(repo.toLowerCase()) ?? null) : null;
}

export function appWebhookSecrets(): string[] {
  return secrets;
}

// Who the commits in a repo go as, when it's an App's bot (#610): its
// workspace's App, or the default one's for a repo without a GitHub of its
// own. Null with a token: the clone keeps the host's git user.
export function commitIdentity(repo: string | null | undefined): CommitIdentity | null {
  const own = identityOf(repo);
  if (own) return own.app ? { name: own.login, email: own.app.email } : null;
  return defaultBot;
}

// For tests.
export function setIdentities(entries: Array<[string, RepoIdentity]>, webhookSecrets: string[] = [], bot: CommitIdentity | null = null): void {
  byRepo = new Map(entries.map(([repo, identity]) => [repo.toLowerCase(), identity]));
  secrets = webhookSecrets;
  defaultBot = bot;
}

export async function loadIdentities(db: Querier, key: string): Promise<number> {
  if (!key) return 0;
  const fallback = await githubConnection(db);
  const rows = await db
    .selectFrom('projects')
    .innerJoin('workspaces', 'workspaces.id', 'projects.workspace_id')
    .innerJoin('connections', 'connections.id', 'workspaces.code_connection_id')
    .select(['projects.repo', 'connections.id', 'connections.credential_kind', 'connections.credential_sealed', 'connections.config'])
    .where('connections.integration', '=', 'github')
    .where('connections.disabled_at', 'is', null)
    .where(sql<boolean>`'code' = any(connections.roles)`)
    .execute();

  const next = new Map<string, RepoIdentity>();
  const found = new Map<string, RepoIdentity | null>();
  const webhookSecrets = new Set<string>();
  const appOf = async (row: (typeof rows)[number]): Promise<RepoIdentity | null> => {
    const opened = openCredential(row.credential_sealed, key);
    if (!opened) return null;
    if (row.credential_kind !== 'app') {
      const login = typeof row.config.login === 'string' ? row.config.login : '';
      return { connectionId: row.id, token: opened, login };
    }
    const app = appConfigOf(row.config);
    const sealed = appSecretsOf(opened);
    if (!app || !sealed) return null;
    if (sealed.webhookSecret) webhookSecrets.add(sealed.webhookSecret);
    const token = await installationTokens.token(row.id, app, sealed.privateKey);
    return {
      connectionId: row.id,
      token,
      login: botLogin(app.slug),
      app: { email: botEmail(app.slug, app.botId), webhookSecret: sealed.webhookSecret ?? null },
    };
  };

  for (const row of rows) {
    if (!found.has(row.id)) {
      const identity = await appOf(row).catch((error: unknown) => {
        log.error(`integraciones: no se pudo abrir la conexión de GitHub ${row.id}`, error);
        return null;
      });
      found.set(row.id, identity);
    }
    // The default connection's repos go with config's, as before.
    const identity = found.get(row.id);
    if (identity && row.id !== fallback?.id) next.set(row.repo.toLowerCase(), identity);
  }
  // The default's App secret too, when it's one (it's not in a repo's map), and its bot.
  let bot: CommitIdentity | null = null;
  if (fallback?.credential_kind === 'app') {
    const sealed = appSecretsOf(openCredential(fallback.credential_sealed, key) ?? '');
    if (sealed?.webhookSecret) webhookSecrets.add(sealed.webhookSecret);
    const app = appConfigOf(fallback.config);
    if (app) bot = { name: botLogin(app.slug), email: botEmail(app.slug, app.botId) };
  }
  byRepo = next;
  secrets = [...webhookSecrets];
  defaultBot = bot;
  return next.size;
}

import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { connectionRow, githubConnection, openCredential, workspaceOf } from '../registry/credentials.js';
import { appConfigOf, appSecretsOf, mintInstallationToken } from './app.js';
import { mintReadToken } from './read-token.js';
import { parseRepo } from './rest.js';

// What a run on another machine reads GitHub with (#1340). With a GitHub
// App, ronin's for reading or the workspace's own, a token of an hour that
// only reads that repo: for git, and for the agent too. With a personal
// token there's only that one: git's, never the agent's.

const READ_ONLY = { contents: 'read', pull_requests: 'read', issues: 'read', metadata: 'read' } as const;

// In the repo's context (withActiveRepo): config.githubToken is its workspace's.
export async function runnerGithubToken(repo: string): Promise<{ git: string; agent: string | null }> {
  const read = (await mintReadToken(repo)) ?? (await fromApp(repo));
  if (read) return { git: read, agent: read };
  if (!config.githubToken) throw new Error(`no hay una credencial de GitHub para ${repo}`);

  return { git: config.githubToken, agent: null };
}

async function fromApp(repo: string): Promise<string | null> {
  const db = getDb();
  const connection = (await connectionRow(db, (await workspaceOf(db, repo))?.code_connection_id ?? null)) ?? (await githubConnection(db));
  if (connection?.integration !== 'github' || connection.credential_kind !== 'app') return null;

  const app = appConfigOf(connection.config);
  const secrets = appSecretsOf(openCredential(connection.credential_sealed, config.connectionsKey) ?? '');
  if (!app || !secrets) throw new Error(`no se pudo abrir la GitHub App de ${repo}`);

  return (await mintInstallationToken(app, secrets.privateKey, { only: { repositories: [parseRepo(repo).name], permissions: READ_ONLY } })).token;
}

import { readFile } from 'node:fs/promises';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { connectionRow, githubConnection, openCredential, workspaceOf } from '../registry/credentials.js';
import { appConfigOf, appJwt, appSecretsOf, mintInstallationToken } from './app.js';
import { githubFetch, parseRepo } from './rest.js';

export { appJwt };

// The token an agent reads GitHub with (#257), for `gh` inside its run: a
// credential of GitHub for the agent, not part of the code contract (#970).
// Minted per run by a GitHub App, read-only and limited to the run's repo,
// gone in an hour: the workspace's own, when ronin works as one there, or
// else the one of .env, only for reading. The write token stays with the
// supervisor, which writes through the actions (platform/actions). Without
// any App there is none, and the agent keeps reading with the write token.

// What the agent reads today: the PR, its diff and comments, the issue,
// checks, CI logs and statuses.
export const READ_PERMISSIONS = {
  contents: 'read',
  pull_requests: 'read',
  issues: 'read',
  metadata: 'read',
  checks: 'read',
  actions: 'read',
  statuses: 'read',
} as const;

export class ReadTokenError extends Error {}

export function readTokenConfigured(): boolean {
  return Boolean(config.githubApp.appId && config.githubApp.privateKeyPath);
}

async function json<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new ReadTokenError(`${what}: GitHub respondió ${res.status} ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

// Null without an App. Throws when there is one but the token can't be had:
// the run waits for the next try rather than read with the write token.
export async function mintReadToken(repo: string): Promise<string | null> {
  return (await fromWorkspaceApp(repo)) ?? (await fromReadApp(repo));
}

async function fromWorkspaceApp(repo: string): Promise<string | null> {
  const db = getDb();
  const connection = (await connectionRow(db, (await workspaceOf(db, repo))?.code_connection_id ?? null)) ?? (await githubConnection(db));
  if (connection?.integration !== 'github' || connection.credential_kind !== 'app') return null;

  const app = appConfigOf(connection.config);
  const secrets = appSecretsOf(openCredential(connection.credential_sealed, config.connectionsKey) ?? '');
  if (!app || !secrets) throw new ReadTokenError(`no se pudo abrir la GitHub App de ${repo}`);

  try {
    return (await mintInstallationToken(app, secrets.privateKey, { only: { repositories: [parseRepo(repo).name], permissions: READ_PERMISSIONS } })).token;
  } catch (error) {
    throw new ReadTokenError(`no se pudo crear el token de lectura de ${repo}: ${(error as Error).message}`, { cause: error });
  }
}

async function fromReadApp(repo: string): Promise<string | null> {
  if (!readTokenConfigured()) return null;

  const { owner, name } = parseRepo(repo);
  const jwt = appJwt(config.githubApp.appId, await readFile(config.githubApp.privateKeyPath, 'utf8'));
  const installation = await json<{ id: number }>(
    await githubFetch(`/repos/${owner}/${name}/installation`, { token: jwt }),
    `la GitHub App no está instalada en ${repo}`,
  );
  const minted = await json<{ token: string }>(
    await githubFetch(`/app/installations/${installation.id}/access_tokens`, {
      token: jwt,
      method: 'POST',
      body: { repositories: [name], permissions: READ_PERMISSIONS },
    }),
    `no se pudo crear el token de lectura de ${repo}`,
  );
  return minted.token;
}

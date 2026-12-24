import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeFileAtomic } from '@platform/fs/atomic-json.js';
import { GithubClient } from '@platform/integrations/github/client.js';

// How ronin runs (#503): `team`, a server with its own GitHub account, its
// own login for the dashboard, webhooks and the tailnet; or `personal`, one dev on their
// machine with the GitHub token or App they choose (#1393) and their Claude login.
// RONIN_MODE says which; unset is `team`, as every installation until now.

export type RoninMode = 'team' | 'personal';

export function roninMode(value: string | undefined = process.env.RONIN_MODE): RoninMode {
  const mode = (value ?? '').trim() || 'team';
  if (mode !== 'team' && mode !== 'personal') throw new Error(`RONIN_MODE inválido: ${value} (vale team o personal)`);

  return mode;
}

// What personal mode derives instead of asking for it: who the dev is, the
// login scripts/local.sh hands over (RONIN_OWNER_LOGIN) or, without it, the
// one of the token in the environment; and the secret that seals the
// dashboard's sessions and the Claude tokens, made once. Kept in the data directory (personal.json,
// readable only by ronin's user), so each process doesn't ask GitHub again:
// the login is read again only when the token changes.
export interface PersonalIdentity {
  login: string;
  sessionSecret: string;
}

interface Stored extends Partial<PersonalIdentity> {
  // Which token the login came from: a hash, never the token.
  token?: string;
}

export interface PersonalOptions {
  // The dev's GitHub login, when it's known: nothing to ask GitHub then.
  login?: string;
  token?: string;
  dataDir: string;
  // The GitHub API's root (config.githubApiUrl).
  apiUrl: string;
}

export const personalFile = (dataDir: string) => join(dataDir, 'personal.json');

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 16);

export async function personalIdentity(opts: PersonalOptions): Promise<PersonalIdentity> {
  const path = personalFile(opts.dataDir);
  const stored = await readJson<Stored>(path, () => ({}));
  const token = opts.token ? tokenHash(opts.token) : undefined;
  const sessionSecret = stored.sessionSecret || randomBytes(32).toString('hex');

  // Given, it's that one; with neither, whoever it was the last time.
  const known = opts.login || (!token || stored.token === token ? stored.login : undefined);
  if (known && known === stored.login && stored.sessionSecret) return { login: known, sessionSecret };

  if (!known && !opts.token)
    throw new Error('modo personal: falta saber quién eres en GitHub (RONIN_OWNER_LOGIN): se levanta con scripts/local.sh, que lo pone');

  const login = known ?? (await tokenLogin({ token: opts.token!, apiUrl: opts.apiUrl }));
  await writeFileAtomic(path, `${JSON.stringify({ login, ...(token ? { token } : {}), sessionSecret } satisfies Stored, null, 2)}\n`, { private: true });

  return { login, sessionSecret };
}

async function tokenLogin(opts: { token: string; apiUrl: string }): Promise<string> {
  const client = new GithubClient({ token: opts.token, baseUrl: opts.apiUrl });
  try {
    const { data } = await client.rest<{ login: string }>('GET', '/user');
    return data.login;
  } catch (error) {
    throw new Error(`modo personal: no se pudo saber de quién es RONIN_GITHUB_TOKEN (${error instanceof Error ? error.message : String(error)})`);
  }
}

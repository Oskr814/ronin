import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeFileAtomic } from '@platform/fs/atomic-json.js';
import { GithubClient } from '@platform/integrations/github/client.js';

// How ronin runs (#503): `team`, a server with its own GitHub account, its
// own login for the dashboard, webhooks and the tailnet; or `personal`, one dev on their
// machine with their own `gh auth token` and Claude login, nothing else.
// RONIN_MODE says which; unset is `team`, as every installation until now.

export type RoninMode = 'team' | 'personal';

export function roninMode(value: string | undefined = process.env.RONIN_MODE): RoninMode {
  const mode = (value ?? '').trim() || 'team';
  if (mode !== 'team' && mode !== 'personal') throw new Error(`RONIN_MODE inválido: ${value} (vale team o personal)`);

  return mode;
}

// What personal mode derives instead of asking for it: the dev's login,
// from their token, and the secret that seals the dashboard's sessions and
// the Claude tokens, made once. Kept in the data directory (personal.json,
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
  token: string;
  dataDir: string;
  // The GitHub API's root: api.github.com unless a test's simulator.
  apiUrl?: string;
}

export const personalFile = (dataDir: string) => join(dataDir, 'personal.json');

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex').slice(0, 16);

export async function personalIdentity(opts: PersonalOptions): Promise<PersonalIdentity> {
  const path = personalFile(opts.dataDir);
  const stored = await readJson<Stored>(path, () => ({}));
  const token = tokenHash(opts.token);
  const sessionSecret = stored.sessionSecret || randomBytes(32).toString('hex');

  if (stored.login && stored.token === token && stored.sessionSecret) return { login: stored.login, sessionSecret };

  const login = await tokenLogin(opts);
  await writeFileAtomic(path, `${JSON.stringify({ login, token, sessionSecret } satisfies Stored, null, 2)}\n`, { private: true });

  return { login, sessionSecret };
}

async function tokenLogin(opts: PersonalOptions): Promise<string> {
  const client = new GithubClient({ token: opts.token, ...(opts.apiUrl ? { baseUrl: opts.apiUrl } : {}) });
  try {
    const { data } = await client.rest<{ login: string }>('GET', '/user');
    return data.login;
  } catch (error) {
    throw new Error(`modo personal: no se pudo saber de quién es RONIN_GITHUB_TOKEN (${error instanceof Error ? error.message : String(error)})`);
  }
}

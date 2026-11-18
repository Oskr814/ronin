import { createHash } from 'node:crypto';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { ACCOUNT_REFUSED, GithubUserError } from '@platform/github/github-as-user.js';
import type { Perms } from './team.js';
import { githubFetch } from '@platform/github/rest.js';

// Which repos of repos.json a dashboard session sees (#106). Administrators
// (DASHBOARD_ADMINS) see them all. Anyone else, with their GitHub account
// connected in «Mis cuentas» (#617), sees the ones GitHub says they can at
// least triage, asked with that account: the dashboard never gives more
// than GitHub does. Read-only isn't enough — the dashboard shows
// transcripts, costs and previews. Without it connected (or with one GitHub
// no longer takes), the ones an admin gave them in Ajustes → Usuarios
// (access/team.ts).
//
// Cached per person and account for a few minutes, so someone taken off a
// repo on GitHub stops seeing it here soon after. If GitHub fails, the last
// answer stands; with none, nothing is seen (fails closed).

export type Permission = 'admin' | 'maintain' | 'push' | 'triage' | 'pull';

export interface Access {
  admin: boolean;
  // The productRepo of each repo the session sees, and the permission that lets it.
  // `perms`: what it can do there (#174, access/team.ts), once worked out.
  // 'dado-en-ronin': given in Ajustes → Usuarios, to someone without their GitHub account connected.
  repos: Array<{ repo: string; permission: Permission | 'admin-del-tablero' | 'dado-en-ronin'; perms?: Perms }>;
}

const RANK: Permission[] = ['pull', 'triage', 'push', 'maintain', 'admin'];
export const MIN_PERMISSION: Permission = 'triage';
const TTL_MS = 10 * 60_000;

// The highest of GitHub's `permissions` on the repo, or null without access.
export function highest(permissions: Partial<Record<Permission, boolean>> | undefined): Permission | null {
  return [...RANK].reverse().find((p) => permissions?.[p]) ?? null;
}

export const enough = (permission: Permission | null) => permission !== null && RANK.indexOf(permission) >= RANK.indexOf(MIN_PERMISSION);

// The person's permission on one repo, with their token. 404: no access. A
// 401 (token revoked or expired) is the session's end, as with the actions.
export async function repoPermission(token: string, repo: string): Promise<Permission | null> {
  const response = await githubFetch(`/repos/${repo}`, { token });
  if (response.status === 401) throw new GithubUserError(ACCOUNT_REFUSED, true);
  // An org that restricts OAuth apps answers 403 or 404 too: no access until it approves the dashboard.
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw new Error(`GitHub respondió ${response.status} al leer ${repo}`);
  return highest(((await response.json()) as { permissions?: Partial<Record<Permission, boolean>> }).permissions);
}

type Lookup = (token: string, repo: string) => Promise<Permission | null>;

// The repos the token can at least triage, out of `entries`.
async function lookUp(entries: RepoEntry[], token: string, lookup: Lookup): Promise<Access['repos']> {
  const found = await Promise.all(entries.map(async (entry) => [entry.productRepo, await lookup(token, entry.productRepo)] as const));
  return found.flatMap(([repo, permission]) => (permission && enough(permission) ? [{ repo, permission }] : []));
}

// By person and account: connecting another asks again.
interface Cached<T> {
  value?: T;
  readAt: number;
  reading?: Promise<T>;
}
const cache = new Map<string, Cached<unknown>>();
const keyOf = (login: string, token: string) => `${login}:${createHash('sha256').update(token).digest('hex').slice(0, 16)}`;

// `read`'s answer for the session, kept TTL_MS. The first one is waited for;
// after that, the previous one is served while a new one comes (a revoked
// token then shows on the next request). A token GitHub no longer takes
// goes up to the caller; any other failure keeps the last answer, or
// `fallback` without one.
async function cachedRead<T>(key: string, login: string, now: number, read: () => Promise<T>, fallback: () => T): Promise<T> {
  const entry = (cache.get(key) ?? { readAt: 0 }) as Cached<T>;
  cache.set(key, entry);
  const fresh = entry.value !== undefined && now - entry.readAt < TTL_MS;
  if (!fresh && !entry.reading) {
    entry.reading = read()
      .then((value) => {
        entry.value = value;
        entry.readAt = Date.now();
        return value;
      })
      .catch((error) => {
        if (error instanceof GithubUserError) {
          cache.delete(key);
          throw error;
        }
        log.error(`tablero: no se pudo preguntar a GitHub por ${login}`, error);
        entry.readAt = Date.now();
        entry.value ??= fallback();
        return entry.value;
      })
      .finally(() => {
        entry.reading = undefined;
      });
  }
  if (entry.value !== undefined) entry.reading?.catch(() => undefined);
  return entry.value !== undefined ? entry.value : await entry.reading!;
}

// Admins see every repo. Anyone else, with a GitHub account: what GitHub
// gives it; without one, or with one GitHub no longer takes, null (and
// access/team.ts gives them what an admin did).
export async function sessionAccess(
  session: { login: string; token: string },
  entries: RepoEntry[],
  admins: string[],
  now = Date.now(),
  lookup: Lookup = repoPermission,
): Promise<Access & { github: boolean }> {
  if (admins.includes(session.login))
    return { admin: true, github: false, repos: entries.map((entry) => ({ repo: entry.productRepo, permission: 'admin-del-tablero' as const })) };
  if (!session.token) return { admin: false, github: false, repos: [] };
  const repos = await cachedRead(
    keyOf(session.login, session.token),
    session.login,
    now,
    () => lookUp(entries, session.token, lookup),
    () => [] as Access['repos'],
  ).catch((error: unknown) => {
    if (error instanceof GithubUserError) return null;
    throw error;
  });
  if (!repos) return { admin: false, github: false, repos: [] };
  const known = new Set(entries.map((e) => e.productRepo));
  return { admin: false, github: true, repos: repos.filter((r) => known.has(r.repo)) };
}

export function resetAccessCache(): void {
  cache.clear();
}

// Whether the session sees this repo.
export const sees = (access: Access, repo: string) => access.repos.some((r) => r.repo === repo);

import type { IncomingMessage } from 'node:http';
import { getDb } from '@platform/db/db.js';
import type { Access } from './access.js';

// The workspace the dashboard is in: everything it reads and does is that
// workspace's, as in Linear. The page keeps the choice in a cookie (an
// EventSource can't send a header), and every request narrows the repos the
// person sees to that workspace's, so each page follows without filtering
// on its own. Ajustes isn't narrowed: an admin sets up every workspace there.
//
// A repo no workspace has stays in all of them; without a database there
// are no workspaces, and nothing is narrowed.

export const WORKSPACE_COOKIE = 'ronin_workspace';
const SLUG = /^[a-z0-9-]{1,40}$/;

export interface WorkspaceOption {
  slug: string;
  name: string;
  repos: string[];
  // The slugs it had before (#662): a cookie or a link with one of them still finds it.
  aliases: string[];
}

// `current`: the one applied, null when there's nothing to choose.
// `list`: the person's, each with only the repos they see there.
export interface WorkspaceScope {
  current: string | null;
  list: WorkspaceOption[];
}

export const NO_SCOPE: WorkspaceScope = { current: null, list: [] };

// Which repos each workspace has, read again at most every 10 s: every open
// dashboard asks every few seconds.
const TTL_MS = 10_000;
let memo: { at: number; value: Promise<WorkspaceOption[]> } | null = null;

export function forgetWorkspaces(): void {
  memo = null;
}

async function workspaces(now = Date.now()): Promise<WorkspaceOption[]> {
  const db = getDb();
  if (!db) return [];
  if (!memo || now - memo.at >= TTL_MS) {
    const value = Promise.all([
      db
        .selectFrom('workspaces')
        .leftJoin('projects', 'projects.workspace_id', 'workspaces.id')
        .select(['workspaces.id', 'workspaces.slug', 'workspaces.name', 'projects.repo'])
        .orderBy('workspaces.id')
        .orderBy('projects.repo')
        .execute(),
      db.selectFrom('workspace_slug_aliases').select(['slug', 'workspace_id']).orderBy('slug').execute(),
    ]).then(([rows, aliases]) => {
      const bySlug = new Map<string, WorkspaceOption>();
      for (const row of rows) {
        const entry = bySlug.get(row.slug) ?? {
          slug: row.slug,
          name: row.name,
          repos: [],
          aliases: aliases.filter((a) => a.workspace_id === row.id).map((a) => a.slug),
        };
        if (row.repo) entry.repos.push(row.repo);
        bySlug.set(row.slug, entry);
      }

      return [...bySlug.values()];
    });
    memo = { at: now, value };
    value.catch(() => {
      if (memo?.value === value) memo = null;
    });
  }
  return memo.value;
}

// Each repo's workspace, by slug (#713): the role of a member is the
// workspace's. Empty without a database: everything is `default`.
export async function repoWorkspaces(): Promise<Map<string, string>> {
  return new Map((await workspaces()).flatMap((w) => w.repos.map((repo) => [repo, w.slug] as const)));
}

// The person's workspaces and the one asked for, or their first.
export function scopeOf(all: WorkspaceOption[], access: Access, asked: string | null): { access: Access; scope: WorkspaceScope } {
  const seen = new Set(access.repos.map((r) => r.repo));
  const list = all.map((w) => ({ ...w, repos: w.repos.filter((r) => seen.has(r)) })).filter((w) => w.repos.length > 0);
  const current = list.find((w) => w.slug === asked) ?? list.find((w) => asked !== null && w.aliases.includes(asked)) ?? list[0];
  if (!current) return { access, scope: NO_SCOPE };

  const anywhere = new Set(all.flatMap((w) => w.repos));
  const inside = new Set(current.repos);
  return {
    access: { ...access, repos: access.repos.filter((r) => inside.has(r.repo) || !anywhere.has(r.repo)) },
    scope: { current: current.slug, list },
  };
}

export function askedWorkspace(req: Pick<IncomingMessage, 'headers'>): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name !== WORKSPACE_COOKIE) continue;
    const value = decodeURIComponent(rest.join('='));
    return SLUG.test(value) ? value : null;
  }
  return null;
}

// Ajustes sees every workspace.
const UNSCOPED = ['/api/settings'];

export async function scopeRequest(req: Pick<IncomingMessage, 'headers'>, path: string, access: Access): Promise<{ access: Access; scope: WorkspaceScope }> {
  const { access: scoped, scope } = scopeOf(await workspaces(), access, askedWorkspace(req));
  const unscoped = UNSCOPED.some((p) => path === p || path.startsWith(`${p}/`));
  return { access: unscoped ? access : scoped, scope };
}

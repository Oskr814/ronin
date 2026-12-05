import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Access, SetPerms, TeamFile, RepoGrant, Perms } from './types.js';
import { install } from '@platform/config/reach.js';
import { getDb } from '@platform/db/db.js';
import { readTeamDb, withTeamDb } from './team-store.js';
import { repoWorkspaces } from './workspace-scope.js';

// The team of the dashboard (#174, stage 2): who they are (their profile),
// their role and what they can do in each repo. In the database (#663,
// team-store.ts). Only these roles say what each one sees and does (#834):
// who gets in is the team and the admins (DASHBOARD_ADMINS and the team's),
// and a member sees the repos of each workspace where their role isn't none.

export const PERMS = ['notas', 'aprobar', 'acciones', 'desplegar'] as const;
export type Perm = (typeof PERMS)[number];

export const SETS = {
  todo: { notas: true, aprobar: true, acciones: true },
  reuniones: { notas: true, aprobar: true, acciones: false },
  lectura: { notas: false, aprobar: false, acciones: false },
} satisfies Record<string, SetPerms>;
export type SetName = keyof typeof SETS;
export const isSetName = (value: unknown): value is SetName => typeof value === 'string' && value in SETS;

// A member's role in a workspace (#713): one of the sets, or none (they
// don't see its repos). It holds for every repo of the workspace; a repo
// can have its own (RepoGrant).
export const ROLES = ['todo', 'reuniones', 'lectura', 'ninguno'] as const;
export type Role = (typeof ROLES)[number];
export const isRole = (value: unknown): value is Role => typeof value === 'string' && (ROLES as readonly string[]).includes(value);

const empty = (): TeamFile => ({ people: {} });

export async function readTeam(): Promise<TeamFile> {
  return readTeamDb(getDb());
}

export function withTeam<R>(fn: (team: TeamFile) => R | Promise<R>): Promise<R> {
  return withTeamDb(getDb(), fn);
}

const envLogins = (value: string | undefined) =>
  (value ?? '')
    .split(',')
    .map((u) => u.trim().toLowerCase())
    .filter(Boolean);
// Read again from the environment: config.dashboard's admins are rewritten
// below, so they can't be where the .env value comes from. In personal mode
// (#503) the dashboard is the dev's own, and the dev is its admin: Cuentas de
// Claude, where its token goes, is an admin's.
export const envAdmins = () => [
  ...envLogins(process.env.DASHBOARD_ADMINS),
  ...(install().ownAccount && config.githubLogin ? [config.githubLogin.toLowerCase()] : []),
];

export const isAdmin = (team: TeamFile, login: string) => envAdmins().includes(login) || team.people[login]?.role === 'admin';

// The lists apps/api/http/auth.ts reads at login and on every request
// (config.dashboard, the same object it was given), rewritten from .env and
// the team. Called when the server starts and after every change to the team.
// The admins: .env's and the team's.
export const adminsOf = (team: TeamFile): string[] => [
  ...new Set([
    ...envAdmins(),
    ...Object.entries(team.people)
      .filter(([, m]) => m.role === 'admin')
      .map(([login]) => login),
  ]),
];

// The same, read now (#663): for a process that never loaded the team into
// config.dashboard, as the runner, whose model import writes each person's
// role in the workspace.
export async function teamAdmins(): Promise<string[]> {
  return adminsOf(await readTeam());
}

export function applyTeam(
  team: TeamFile,
  target: { admins: string[]; allowedUsers: string[] } = config.dashboard as unknown as { admins: string[]; allowedUsers: string[] },
): void {
  const admins = adminsOf(team);
  // Who else gets in: the team, and nobody who isn't in it (#834).
  const allowed = Object.keys(team.people);
  target.admins.splice(0, target.admins.length, ...admins);
  target.allowedUsers.splice(0, target.allowedUsers.length, ...allowed);
}

export async function loadTeam(): Promise<void> {
  try {
    applyTeam(await readTeam());
  } catch (error) {
    log.error('equipo: no se pudo leer de la base, quedan los de .env', error);
  }
}

// Personalizado (#174) is gone: its nearest role.
function nearest(custom: SetPerms): Role {
  if (custom.acciones) return 'todo';
  return custom.notas || custom.aprobar ? 'reuniones' : 'lectura';
}

// The repo's own role, if it has one.
export function repoRoleOf(grant: RepoGrant | undefined): Role | undefined {
  if (!grant) return undefined;
  if (grant.hidden) return 'ninguno';
  return grant.role ?? grant.set ?? (grant.custom ? nearest(grant.custom) : undefined);
}

export const workspaceDefault = (team: TeamFile, workspace: string): Role => team.workspaceDefaults?.[workspace] ?? team.porDefecto ?? 'todo';

// A member's role in a repo of `workspace` and whether they deploy it: the
// repo's own, else the workspace's, else the workspace's default.
export function roleIn(team: TeamFile, login: string, repo: string, workspace: string): { role: Role; desplegar: boolean } {
  const m = team.people[login];
  const grant = m?.repos?.[repo];
  const ws = m?.workspaces?.[workspace];
  const role = repoRoleOf(grant) ?? ws?.role ?? workspaceDefault(team, workspace);
  return { role, desplegar: role !== 'ninguno' && (grant?.desplegar ?? ws?.desplegar ?? false) };
}

const NONE: Perms = { notas: false, aprobar: false, acciones: false, desplegar: false };

export function permsFor(team: TeamFile, login: string, repo: string, workspace = ''): Perms {
  if (isAdmin(team, login)) return { notas: true, aprobar: true, acciones: true, desplegar: true };
  const { role, desplegar } = roleIn(team, login, repo, workspace);
  return role === 'ninguno' ? NONE : { ...SETS[role], desplegar };
}

// Which repos a session sees and what it can do in each, by its role in
// each repo's workspace (#713, #834). An admin, every repo.
export async function teamAccess(session: { login: string }, entries: RepoEntry[]): Promise<Access> {
  const team = await readTeam().catch((error) => {
    log.error('equipo: no se pudo leer de la base, uso solo lo de .env', error);
    return empty();
  });
  const workspaceOf = await repoWorkspaces();
  // A repo in no workspace has only the installation's default role.
  const ws = (repo: string) => workspaceOf.get(repo) ?? '';
  const login = session.login;
  if (adminsOf(team).includes(login))
    return { admin: true, repos: entries.map((e) => ({ repo: e.productRepo, role: 'admin', perms: permsFor(team, login, e.productRepo) })) };
  const repos = entries.flatMap((e) => {
    const { role } = roleIn(team, login, e.productRepo, ws(e.productRepo));

    return role === 'ninguno' ? [] : [{ repo: e.productRepo, role, perms: permsFor(team, login, e.productRepo, ws(e.productRepo)) }];
  });

  return { admin: false, repos };
}

// Whether the session can do that in the repo. Without permissions worked
// out (a test, an older Access), what was allowed before: everything but
// deploying, which was the admins'.
export function can(access: Access, repo: string, perm: Perm): boolean {
  if (access.admin) return true;
  const entry = access.repos.find((r) => r.repo === repo);
  if (!entry) return false;
  return entry.perms ? entry.perms[perm] : perm !== 'desplegar';
}

// When each one last used the dashboard, written at most every few minutes.
const SEEN_EVERY_MS = 10 * 60_000;
const seen = new Map<string, number>();
export async function touchSeen(login: string, now = Date.now()): Promise<void> {
  if (now - (seen.get(login) ?? 0) < SEEN_EVERY_MS) return;
  seen.set(login, now);
  await withTeam((team) => {
    team.people[login] = { ...(team.people[login] ?? {}), lastSeenAt: new Date(now).toISOString() };
  }).catch((error) => log.error(`equipo: no se pudo anotar la entrada de ${login}`, error));
}

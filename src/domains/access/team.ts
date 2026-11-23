import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { readJson, withJson } from '@platform/fs/atomic-json.js';
import { sessionAccess, type Access } from './access.js';
import type { NotifyEvent } from '@platform/notify/notifications.js';
import { install } from '@platform/config/reach.js';
import { getDb } from '@platform/db/db.js';
import { readTeamDb, withTeamDb } from './team-store.js';
import { repoWorkspaces } from './workspace-scope.js';

// The team that enters the dashboard with GitHub (#174, stage 2): who they
// are (their profile), their role and what they can do in each repo. In the
// database since #663 (team-store.ts); without one, in
// <SETTINGS_DATA_DIR>/people.json. GitHub still says which repos each one
// sees (access/access.ts); here an admin can only take some away and limit what
// they do in them, never give more.
//
// Nothing configured, everything works as before: DASHBOARD_ADMINS are the
// admins, DASHBOARD_ALLOWED_USERS who gets in, and a member does everything
// but deploy in the repos GitHub gives them.

export const PERMS = ['notas', 'aprobar', 'acciones', 'desplegar'] as const;
export type Perm = (typeof PERMS)[number];
export type Perms = Record<Perm, boolean>;

// What a member does in a repo: one of these sets, or their own choice of
// the three. Deploying goes apart, given repo by repo: it was admins only
// before (#158), and no set turns it on for everyone.
type SetPerms = Omit<Perms, 'desplegar'>;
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

export interface WorkspaceGrant {
  role?: Role;
  desplegar?: boolean;
}

// A repo's exception to the workspace's role (#713): `role` and `desplegar`.
// What was saved repo by repo before (#174) still reads as one: `set` is
// its role, `hidden` is none, and `custom` (Personalizado, gone) the
// nearest role.
export interface RepoGrant {
  role?: Role;
  desplegar?: boolean;
  set?: SetName;
  custom?: SetPerms;
  hidden?: boolean;
}

export interface Member {
  name?: string;
  email?: string;
  // Who they are in each repo's Linear team, by productRepo.
  linear?: Record<string, { id: string; name: string }>;
  role?: 'admin' | 'member';
  // Their role in each workspace, by slug (#713).
  workspaces?: Record<string, WorkspaceGrant>;
  repos?: Record<string, RepoGrant>;
  addedBy?: string;
  addedAt?: string;
  lastSeenAt?: string;
  // The emails they chose per repo (#174, stage 4; platform/notify/notifications.ts reads them).
  notify?: Record<string, NotifyEvent[]>;
}

export interface TeamFile {
  people: Record<string, Member>;
  // Who gets in: anyone GitHub lets triage a repo, or only the people listed
  // here (and the admins). Unset, DASHBOARD_ALLOWED_USERS decides, as before.
  entrada?: 'github' | 'lista';
  // The set of a member in a repo they have none chosen for. Unset: todo.
  // Since #713, what a workspace without its own default takes.
  porDefecto?: SetName;
  // Each workspace's default role, by slug (#713): the one of whoever
  // enters it without one chosen.
  workspaceDefaults?: Record<string, Role>;
}

export const teamPath = () => join(config.settings.dataDir, 'people.json');
const empty = (): TeamFile => ({ people: {} });

export async function readTeam(): Promise<TeamFile> {
  const db = getDb();
  if (db) return readTeamDb(db);
  const team = await readJson(teamPath(), empty);
  team.people ??= {};
  return team;
}

export function withTeam<R>(fn: (team: TeamFile) => R | Promise<R>): Promise<R> {
  const db = getDb();
  if (db) return withTeamDb(db, fn);
  return withJson(teamPath(), empty, (team) => {
    team.people ??= {};
    return fn(team);
  });
}

const envLogins = (value: string | undefined) =>
  (value ?? '')
    .split(',')
    .map((u) => u.trim().toLowerCase())
    .filter(Boolean);
// Read again from the environment: config.dashboard's lists are rewritten
// below, so they can't be where the .env values come from. In personal mode
// (#503) the dashboard is the dev's own, and the dev is its admin: Cuentas de
// Claude, where its token goes, is an admin's.
export const envAdmins = () => [
  ...envLogins(process.env.DASHBOARD_ADMINS),
  ...(install().ownAccount && config.githubLogin ? [config.githubLogin.toLowerCase()] : []),
];
const envAllowed = () => envLogins(process.env.DASHBOARD_ALLOWED_USERS);

export const isAdmin = (team: TeamFile, login: string) => envAdmins().includes(login) || team.people[login]?.role === 'admin';

export function entryModeOf(team: TeamFile): 'github' | 'lista' {
  return team.entrada ?? (envAllowed().length ? 'lista' : 'github');
}

// The lists apps/api/http/auth.ts reads at login and on every request (config.dashboard,
// the same object it was given), rewritten from .env and people.json. Called
// when the server starts and after every change to the team. With entrada
// "lista", DASHBOARD_ALLOWED_USERS stays in: nobody it let in is shut out
// by switching.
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
  const allowed = entryModeOf(team) === 'github' ? [] : [...new Set([...envAllowed(), ...Object.keys(team.people)])];
  target.admins.splice(0, target.admins.length, ...admins);
  target.allowedUsers.splice(0, target.allowedUsers.length, ...allowed);
}

export async function loadTeam(): Promise<void> {
  try {
    applyTeam(await readTeam());
  } catch (error) {
    log.error(`equipo: no se pudo leer ${teamPath()}, quedan los de .env`, error);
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

// Whether an admin gave the member the repo, in its workspace or in the repo
// itself: what they see without their GitHub account connected (#617).
function given(team: TeamFile, login: string, repo: string, workspace: string): boolean {
  const m = team.people[login];
  const grant = m?.repos?.[repo];
  const chosen = repoRoleOf(grant) ?? m?.workspaces?.[workspace]?.role;
  if (chosen) return chosen !== 'ninguno';
  return grant?.desplegar === true;
}

// Which repos a session sees and what it can do in each: GitHub's answer
// with their connected account (access/access.ts), less the ones where
// their role is none; without one, what an admin gave them. With each
// repo's permissions, by its workspace (#713).
export async function teamAccess(session: { login: string; token: string }, entries: RepoEntry[]): Promise<Access> {
  const team = await readTeam().catch((error) => {
    log.error(`equipo: no se pudo leer ${teamPath()}, uso solo lo de .env`, error);
    return empty();
  });
  const base = await sessionAccess(session, entries, adminsOf(team));
  const workspaceOf = await repoWorkspaces();
  // A repo in no workspace has only the installation's default role.
  const ws = (repo: string) => workspaceOf.get(repo) ?? '';
  const login = session.login;
  if (base.admin) return { admin: true, repos: base.repos.map((r) => ({ ...r, perms: permsFor(team, login, r.repo, ws(r.repo)) })) };
  const repos: Access['repos'] = base.github
    ? base.repos.filter((r) => roleIn(team, login, r.repo, ws(r.repo)).role !== 'ninguno')
    : entries.filter((e) => given(team, login, e.productRepo, ws(e.productRepo))).map((e) => ({ repo: e.productRepo, permission: 'dado-en-ronin' as const }));
  return { admin: false, repos: repos.map((r) => ({ ...r, perms: permsFor(team, login, r.repo, ws(r.repo)) })) };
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

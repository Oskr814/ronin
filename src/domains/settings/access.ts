import { log } from '@platform/logger.js';
import { getDb } from '@platform/db/db.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { SettingsError, record } from './settings.js';
import { githubRole } from './users.js';
import { applyTeam, envAdmins, isAdmin, isRole, readTeam, repoRoleOf, roleIn, withTeam, workspaceDefault, type Role } from '../access/team.js';
import type { Member, RepoGrant, TeamFile } from '@domains/access/types.js';
import { listWorkspaces } from '../model/workspaces.js';

// A workspace's Acceso (#713), admins only: who works in it and what they
// can do. A role per person holds for all its repos; a repo can have its
// own. Whoever enters without one chosen has the workspace's default.
//   GET  /api/settings/workspaces/<slug>/access          the people, their role and each repo
//   POST /api/settings/workspaces/<slug>/access          { login, role?: Role | null, desplegar?: boolean }
//   POST /api/settings/workspaces/<slug>/access/repo     { login, repo, role?: Role | null, desplegar?: boolean | null }
//   POST /api/settings/workspaces/<slug>/access/default  { role }
// GitHub still caps it: what GitHub doesn't give, nobody sees.

export const ROLE_NAME: Record<Role, string> = { todo: 'Todo', reuniones: 'Reuniones', lectura: 'Lectura', ninguno: 'Sin acceso' };

// The workspaces, their names and repos; without a database, the one
// there is, with every repo.
export async function workspacesOf(entries: RepoEntry[]): Promise<Array<{ slug: string; name: string; repos: string[] }>> {
  const db = getDb();
  if (!db) return [{ slug: 'default', name: 'ronin', repos: entries.map((e) => e.productRepo) }];
  return (await listWorkspaces(db)).map((w) => ({ slug: w.slug, name: w.name, repos: w.repos }));
}

async function workspaceOf(slug: string, entries: RepoEntry[]): Promise<{ slug: string; name: string; repos: string[] }> {
  const w = (await workspacesOf(entries)).find((x) => x.slug === slug);
  if (!w) throw new SettingsError(`No hay un workspace ${slug}.`, { status: 404 });
  return w;
}

// A member's role in each workspace, for Usuarios: the chosen one or the
// default, and how many of its repos have their own.
export function rolesByWorkspace(team: TeamFile, login: string, workspaces: Array<{ slug: string; name: string; repos: string[] }>) {
  const m = team.people[login];
  return workspaces.map((w) => {
    const chosen = m?.workspaces?.[w.slug]?.role;
    return {
      slug: w.slug,
      name: w.name,
      role: chosen ?? null,
      default: workspaceDefault(team, w.slug),
      exceptions: w.repos.filter((repo) => Object.keys(ownOf(m?.repos?.[repo])).length).length,
    };
  });
}

const needPerson = (team: TeamFile, login: string) => {
  if (isAdmin(team, login)) throw new SettingsError('Es administrador: tiene todo en todos los workspaces.', { status: 409 });
  if (!team.people[login]) throw new SettingsError('Esa persona no está en la lista.', { status: 404 });
};

const deployLabel = (on: boolean) => (on ? ' + desplegar' : '');

export async function workspaceAccessView(slug: string, entries: RepoEntry[]): Promise<unknown> {
  const w = await workspaceOf(slug, entries);
  const team = await readTeam();
  const deploys = entries.some((e) => w.repos.includes(e.productRepo) && e.deploy);
  const logins = [...new Set([...envAdmins(), ...Object.keys(team.people)])].sort();
  const people = await Promise.all(
    logins.map(async (login) => {
      const m: Member = team.people[login] ?? {};
      const admin = isAdmin(team, login);
      const own = m.workspaces?.[slug];
      const repos = await Promise.all(
        w.repos.map(async (repo) => {
          const github = await githubRole(repo, login).catch((error) => {
            log.error(`acceso: no se pudo leer el permiso de ${login} en ${repo}`, error);
            return undefined;
          });
          const grant = m.repos?.[repo];
          const { role, desplegar } = admin ? { role: 'todo' as const, desplegar: true } : roleIn(team, login, repo, slug);
          return {
            repo,
            github: github ?? null,
            role,
            desplegar,
            // The repo's own, if it has one (also what was saved repo by repo before #713).
            own: admin ? {} : ownOf(grant),
          };
        }),
      );
      return {
        login,
        ...(m.name ? { name: m.name } : {}),
        ...(m.email ? { email: m.email } : {}),
        admin,
        envAdmin: envAdmins().includes(login),
        role: own?.role ?? null,
        desplegar: own?.desplegar === true,
        ...(m.lastSeenAt ? { lastSeenAt: m.lastSeenAt } : {}),
        repos,
      };
    }),
  );
  return { workspace: { slug: w.slug, name: w.name }, repos: w.repos, deploys, default: workspaceDefault(team, slug), people };
}

function ownOf(grant: RepoGrant | undefined): { role?: Role; desplegar?: boolean } {
  if (!grant) return {};
  const role = repoRoleOf(grant);
  return { ...(role ? { role } : {}), ...(grant.desplegar !== undefined ? { desplegar: grant.desplegar } : {}) };
}

const loginOf = (body: Record<string, unknown>) => (typeof body.login === 'string' ? body.login.trim().toLowerCase() : '');

// A person's role in the workspace, and whether they deploy its repos.
// role null: back to the workspace's default.
export async function setWorkspaceRole(admin: string, slug: string, body: Record<string, unknown>, entries: RepoEntry[]): Promise<unknown> {
  const w = await workspaceOf(slug, entries);
  const login = loginOf(body);
  if (body.role !== undefined && body.role !== null && !isRole(body.role)) throw new SettingsError('Ese rol no existe.');
  if (body.desplegar !== undefined && typeof body.desplegar !== 'boolean') throw new SettingsError('Desplegar es sí o no.');
  const change = await withTeam((team) => {
    needPerson(team, login);
    const m: Member = { ...team.people[login] };
    const before = { ...(m.workspaces?.[slug] ?? {}) };
    const grant = { ...before };
    if (body.role !== undefined) {
      if (body.role === null) delete grant.role;
      else grant.role = body.role as Role;
    }
    if (body.desplegar !== undefined) {
      if (body.desplegar) grant.desplegar = true;
      else delete grant.desplegar;
    }
    const workspaces = { ...(m.workspaces ?? {}) };
    if (Object.keys(grant).length) workspaces[slug] = grant;
    else delete workspaces[slug];
    if (Object.keys(workspaces).length) m.workspaces = workspaces;
    else delete m.workspaces;
    team.people[login] = m;
    applyTeam(team);
    const label = (g: typeof grant) =>
      `${g.role ? ROLE_NAME[g.role] : `${ROLE_NAME[workspaceDefault(team, slug)]} (por defecto)`}${deployLabel(g.desplegar === true)}`;
    return { from: label(before), to: label(grant) };
  });
  if (change.from !== change.to) await record({ login: admin, what: `Acceso · ${w.name} · @${login}`, ...change });
  return workspaceAccessView(slug, entries);
}

// A repo's own role for the person, or none (role and desplegar null: as the workspace).
export async function setRepoRole(admin: string, slug: string, body: Record<string, unknown>, entries: RepoEntry[]): Promise<unknown> {
  const w = await workspaceOf(slug, entries);
  const login = loginOf(body);
  const repo = typeof body.repo === 'string' ? body.repo : '';
  if (!w.repos.includes(repo)) throw new SettingsError(`${repo || 'Ese repositorio'} no está en ${w.name}.`);
  if (body.role !== undefined && body.role !== null && !isRole(body.role)) throw new SettingsError('Ese rol no existe.');
  if (body.desplegar !== undefined && body.desplegar !== null && typeof body.desplegar !== 'boolean')
    throw new SettingsError('Desplegar es sí, no o como el workspace.');
  const change = await withTeam((team) => {
    needPerson(team, login);
    const m: Member = { ...team.people[login] };
    const before = ownOf(m.repos?.[repo]);
    // What was saved before #713 (a set, hidden, Personalizado) becomes a role.
    const grant: RepoGrant = { ...before };
    if (body.role !== undefined) {
      if (body.role === null) delete grant.role;
      else grant.role = body.role as Role;
    }
    if (body.desplegar !== undefined) {
      if (body.desplegar === null) delete grant.desplegar;
      else grant.desplegar = body.desplegar as boolean;
    }
    const repos = { ...(m.repos ?? {}) };
    if (Object.keys(grant).length) repos[repo] = grant;
    else delete repos[repo];
    if (Object.keys(repos).length) m.repos = repos;
    else delete m.repos;
    team.people[login] = m;
    applyTeam(team);
    const label = (g: { role?: Role; desplegar?: boolean }) =>
      [g.role ? ROLE_NAME[g.role] : 'como el workspace', g.desplegar === undefined ? '' : g.desplegar ? 'despliega' : 'no despliega']
        .filter(Boolean)
        .join(', ');
    return { from: label(before), to: label(ownOf(grant)) };
  });
  if (change.from !== change.to) await record({ login: admin, what: `Acceso · ${w.name} · @${login} · ${repo}`, ...change });
  return workspaceAccessView(slug, entries);
}

// The role of whoever enters the workspace without one chosen.
export async function setWorkspaceDefault(admin: string, slug: string, body: Record<string, unknown>, entries: RepoEntry[]): Promise<unknown> {
  const w = await workspaceOf(slug, entries);
  if (!isRole(body.role)) throw new SettingsError('Ese rol no existe.');
  const role = body.role;
  const before = await withTeam((team) => {
    const was = workspaceDefault(team, slug);
    team.workspaceDefaults = { ...(team.workspaceDefaults ?? {}), [slug]: role };
    applyTeam(team);
    return was;
  });
  if (before !== role) await record({ login: admin, what: `Acceso · ${w.name} · rol por defecto`, from: ROLE_NAME[before], to: ROLE_NAME[role] });
  return workspaceAccessView(slug, entries);
}

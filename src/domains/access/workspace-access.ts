import type { RepoEntry } from '@platform/agents/repo-context.js';
import { recordChange, SettingsError } from '@platform/config/settings-store.js';
import { envAdmins, isAdmin, isRole, loadTeam, readTeam, roleIn, workspaceDefault, type Role } from './team.js';
import { setDefaultRole, withMember } from './team-store.js';
import type { Member, RepoGrant, Team, WorkspaceRef } from '@domains/access/types.js';

// A workspace's Acceso (#713), admins only: who works in it and what they
// can do. A role per person holds for all its repos; a repo can have its
// own. Whoever enters without one chosen has the workspace's default.
//   GET  /api/settings/workspaces/<slug>/access          the people, their role and each repo
//   POST /api/settings/workspaces/<slug>/access          { login, role?: Role | null, desplegar?: boolean }
//   POST /api/settings/workspaces/<slug>/access/repo     { login, repo, role?: Role | null, desplegar?: boolean | null }
//   POST /api/settings/workspaces/<slug>/access/default  { role }
// Only these roles say what each one sees (#834).

export const ROLE_NAME: Record<Role, string> = { todo: 'Todo', reuniones: 'Reuniones', lectura: 'Lectura', ninguno: 'Sin acceso' };

// A member's role in each workspace, for Usuarios: the chosen one or the
// default, and how many of its repos have their own.
export function rolesByWorkspace(team: Team, login: string, workspaces: WorkspaceRef[]) {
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

// The person whose access an admin changes: someone of the team, not an admin.
async function needPerson(login: string): Promise<void> {
  const team = await readTeam();
  if (isAdmin(team, login)) throw new SettingsError('Es administrador: tiene todo en todos los workspaces.', { status: 409 });
  if (!team.people[login]) throw new SettingsError('Esa persona no está en la lista.', { status: 404 });
}

const deployLabel = (on: boolean) => (on ? ' + desplegar' : '');

export async function workspaceAccessView(w: WorkspaceRef, entries: RepoEntry[]): Promise<unknown> {
  const { slug } = w;
  const team = await readTeam();
  const deploys = entries.some((e) => w.repos.includes(e.productRepo) && e.deploy);
  const logins = [...new Set([...envAdmins(), ...Object.keys(team.people)])].sort();
  const people = await Promise.all(
    logins.map(async (login) => {
      const m: Member = team.people[login] ?? {};
      const admin = isAdmin(team, login);
      const own = m.workspaces?.[slug];
      const repos = w.repos.map((repo) => {
        const grant = m.repos?.[repo];
        const { role, desplegar } = admin ? { role: 'todo' as const, desplegar: true } : roleIn(team, login, repo, slug);
        return {
          repo,
          role,
          desplegar,
          // The repo's own, if it has one (also what was saved repo by repo before #713).
          own: admin ? {} : ownOf(grant),
        };
      });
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

function ownOf(grant: RepoGrant | undefined): RepoGrant {
  return { ...(grant?.role ? { role: grant.role } : {}), ...(grant?.desplegar !== undefined ? { desplegar: grant.desplegar } : {}) };
}

const loginOf = (body: Record<string, unknown>) => (typeof body.login === 'string' ? body.login.trim().toLowerCase() : '');

// A person's role in the workspace, and whether they deploy its repos.
// role null: back to the workspace's default.
export async function setWorkspaceRole(admin: string, w: WorkspaceRef, body: Record<string, unknown>, entries: RepoEntry[]): Promise<unknown> {
  const { slug } = w;
  const login = loginOf(body);
  if (body.role !== undefined && body.role !== null && !isRole(body.role)) throw new SettingsError('Ese rol no existe.');
  if (body.desplegar !== undefined && typeof body.desplegar !== 'boolean') throw new SettingsError('Desplegar es sí o no.');
  await needPerson(login);
  const team = await readTeam();
  const done = await withMember(login, (m: Member) => {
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
    const label = (g: typeof grant) =>
      `${g.role ? ROLE_NAME[g.role] : `${ROLE_NAME[workspaceDefault(team, slug)]} (por defecto)`}${deployLabel(g.desplegar === true)}`;

    return { from: label(before), to: label(grant) };
  });
  if (!done) throw new SettingsError('Esa persona no está en la lista.', { status: 404 });

  const change = done.result;
  await loadTeam();
  if (change.from !== change.to) await recordChange({ login: admin, what: `Acceso · ${w.name} · @${login}`, ...change });
  return workspaceAccessView(w, entries);
}

// A repo's own role for the person, or none (role and desplegar null: as the workspace).
export async function setRepoRole(admin: string, w: WorkspaceRef, body: Record<string, unknown>, entries: RepoEntry[]): Promise<unknown> {
  const login = loginOf(body);
  const repo = typeof body.repo === 'string' ? body.repo : '';
  if (!w.repos.includes(repo)) throw new SettingsError(`${repo || 'Ese repositorio'} no está en ${w.name}.`);
  if (body.role !== undefined && body.role !== null && !isRole(body.role)) throw new SettingsError('Ese rol no existe.');
  if (body.desplegar !== undefined && body.desplegar !== null && typeof body.desplegar !== 'boolean')
    throw new SettingsError('Desplegar es sí, no o como el workspace.');
  await needPerson(login);
  const done = await withMember(login, (m: Member) => {
    const before = ownOf(m.repos?.[repo]);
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
    const label = (g: { role?: Role; desplegar?: boolean }) =>
      [g.role ? ROLE_NAME[g.role] : 'como el workspace', g.desplegar === undefined ? '' : g.desplegar ? 'despliega' : 'no despliega']
        .filter(Boolean)
        .join(', ');

    return { from: label(before), to: label(ownOf(grant)) };
  });
  if (!done) throw new SettingsError('Esa persona no está en la lista.', { status: 404 });

  const change = done.result;
  await loadTeam();
  if (change.from !== change.to) await recordChange({ login: admin, what: `Acceso · ${w.name} · @${login} · ${repo}`, ...change });
  return workspaceAccessView(w, entries);
}

// The role of whoever enters the workspace without one chosen.
export async function setWorkspaceDefault(admin: string, w: WorkspaceRef, body: Record<string, unknown>, entries: RepoEntry[]): Promise<unknown> {
  const { slug } = w;
  if (!isRole(body.role)) throw new SettingsError('Ese rol no existe.');
  const role = body.role;
  const before = (await setDefaultRole(slug, role)) ?? 'todo';
  await loadTeam();
  if (before !== role) await recordChange({ login: admin, what: `Acceso · ${w.name} · rol por defecto`, from: ROLE_NAME[before], to: ROLE_NAME[role] });
  return workspaceAccessView(w, entries);
}

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// The team, its accounts, Ajustes' record and the workspaces, in the database (#831).
const db = useTestDb(['settings_log', 'team_members', 'team_settings', 'person_accounts', 'identity_accounts', 'users', 'portal_users']);

vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();
  Object.assign(real.config, { githubToken: 'ronin', gmailUser: '' });
  Object.assign(real.config.dashboard, { url: 'https://ronin.example.com', admins: [], allowedUsers: [] });

  return {
    ...real,
    taskEnvModel: () => undefined,
    taskEnvEffort: () => undefined,
    taskDefaultModel: (t: string) => (t === 'write-update' ? 'haiku' : undefined),
  };
});
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { config } = await import('@platform/config/config.js');
const { readSettingsLog } = await import('@platform/config/settings-store.js');
const { addUser, giveUserAccount, removeUser, updateTeamDefaults, updateTeamUser, userView, usersView } = await import('../users.js');

const SC = 'northwind/shoppingcart';
const BM = 'Contoso/contoso';
const ENTRIES = [
  { productRepo: SC, productRepoPath: '/sc' },
  { productRepo: BM, productRepoPath: '/bm' },
];
// The workspace as Ajustes reads it (settings/workspaces.ts, workspaceRef).
const W = { slug: 'default', name: 'ronin', repos: [BM, SC] };
// GitHub: ana can push to shoppingcart only; ghost doesn't exist.
const fetchMock = vi.fn(async (url: string) => {
  const u = String(url);
  if (u.endsWith('/users/ghost')) return new Response('', { status: 404 });
  if (u.includes('/users/')) return new Response('{}', { status: 200 });
  const m = /repos\/(.+)\/collaborators\/(.+)\/permission/.exec(u);
  if (m && m[1] === SC && m[2] !== 'nadie') return new Response(JSON.stringify({ permission: 'write', role_name: 'write' }), { status: 200 });
  return new Response('', { status: 404 });
});

// The installation's one workspace, with both repos.

beforeEach(() => {
  process.env.DASHBOARD_ADMINS = 'jefa';
  delete process.env.DASHBOARD_ALLOWED_USERS;
  config.dashboard.admins.splice(0);
  config.dashboard.allowedUsers.splice(0);
  vi.stubGlobal('fetch', fetchMock);
});

describe('addUser', () => {
  it('adds someone, records it, and refuses twice or a login that is no login', async () => {
    await addUser('jefa', { login: '@Ana', role: 'member' });
    await expect(addUser('jefa', { login: 'ana' })).rejects.toThrow(/ya está/);
    await expect(addUser('jefa', { login: 'no válido' })).rejects.toThrow(/solo puede tener/);
    const view = (await usersView([W])) as {
      people: Array<{ login: string; role: string; addedBy?: string; workspaces: unknown[] }>;
    };
    expect(view.people.map((p) => p.login)).toEqual(['ana', 'jefa']);
    // #713: their role in each workspace, the one there is.
    expect(view.people[0]).toMatchObject({
      role: 'member',
      addedBy: 'jefa',
      workspaces: [{ slug: 'default', name: 'ronin', role: null, default: 'todo', exceptions: 0 }],
    });
    expect((await readSettingsLog())[0]).toMatchObject({ login: 'jefa', what: 'Usuarios · @ana', to: 'agregado como miembro' });
  });
});

// #617: their account of ronin, what they enter the dashboard with.
describe("a person's account", () => {
  it('gives it with the email, the link coming back when the mail does not go out', async () => {
    const out = (await addUser('jefa', { login: 'ana', email: 'Ana@Example.com' })) as { sent: boolean; url?: string };

    const view = (await userView('ana', ENTRIES, [W])) as { account: { email: string; hasPassword: boolean; link?: { kind: string } }; email: string };
    expect(out.sent).toBe(false);
    expect(out.url).toMatch(/^https:\/\/ronin\.example\.com\/contrasena\?token=/);
    expect(view.account).toMatchObject({ email: 'ana@example.com', hasPassword: false, link: { kind: 'invite' } });
    expect(view.email).toBe('ana@example.com');
  });

  it("takes the portal's account with the same email: they're the same from now on", async () => {
    const { createUser } = await import('@domains/access/accounts.js');
    const portal = await createUser({ email: 'ana@example.com', name: 'Ana', grants: [], createdBy: 'jefa' });
    await addUser('jefa', { login: 'ana' });

    await giveUserAccount('jefa', 'ana', { email: 'ana@example.com' });

    const { findUserByLogin } = await import('@domains/access/accounts.js');
    expect((await findUserByLogin('ana'))?.id).toBe(portal.id);
  });

  it('takes it off the dashboard when the person goes off the list, but keeps it for the portal', async () => {
    await addUser('jefa', { login: 'ana', email: 'ana@example.com' });

    await removeUser('jefa', 'ana');

    const { findUserByEmail } = await import('@domains/access/accounts.js');
    expect((await findUserByEmail('ana@example.com'))?.login).toBeUndefined();
  });
});

describe('updateTeamUser', () => {
  it('makes an admin, who then gets in as one', async () => {
    await addUser('jefa', { login: 'ana' });
    await updateTeamUser('jefa', 'ana', { role: 'admin' }, ENTRIES, [W]);
    expect(config.dashboard.admins).toEqual(['jefa', 'ana']);
  });

  it('never touches an admin of .env, nor lets one demote themselves', async () => {
    await expect(updateTeamUser('luis', 'jefa', { role: 'member' }, ENTRIES, [W])).rejects.toThrow(/DASHBOARD_ADMINS/);
    await addUser('jefa', { login: 'luis', role: 'admin' });
    await expect(updateTeamUser('luis', 'luis', { role: 'member' }, ENTRIES, [W])).rejects.toThrow(/a ti mismo/);
  });

  // #713: what they do is in each workspace's Acceso; here, only their role in each.
  it('shows their role in each workspace, and how many repos have their own', async () => {
    await addUser('jefa', { login: 'ana' });
    const { setRepoRole, setWorkspaceRole } = await import('../workspace-access.js');
    await setWorkspaceRole('jefa', W, { login: 'ana', role: 'lectura' }, ENTRIES);
    await setRepoRole('jefa', W, { login: 'ana', repo: BM, role: 'ninguno' }, ENTRIES);

    const view = (await userView('ana', ENTRIES, [W])) as { workspaces: unknown[]; repos?: unknown };

    expect(view.workspaces).toEqual([{ slug: 'default', name: 'ronin', role: 'lectura', default: 'todo', exceptions: 1 }]);
    expect(view.repos).toBeUndefined();
  });

  it('corrects their name and email', async () => {
    await addUser('jefa', { login: 'ana' });
    await updateTeamUser('jefa', 'ana', { name: 'Ana Rivera', email: 'Persona@Gmail.com' }, ENTRIES, [W]);
    expect(await userView('ana', ENTRIES, [W])).toMatchObject({ name: 'Ana Rivera', email: 'persona@gmail.com' });
    await expect(updateTeamUser('jefa', 'ana', { email: 'nada' }, ENTRIES, [W])).rejects.toThrow(/correo/);
  });
});

describe('removeUser', () => {
  it('takes someone off, but never an admin of .env nor oneself', async () => {
    await addUser('jefa', { login: 'ana' });
    await removeUser('jefa', 'ana');
    expect(await userView('ana', ENTRIES, [W])).toBeNull();
    await expect(removeUser('luis', 'jefa')).rejects.toThrow(/DASHBOARD_ADMINS/);
    await addUser('jefa', { login: 'luis', role: 'admin' });
    await expect(removeUser('luis', 'luis')).rejects.toThrow(/a ti mismo/);
  });
});

describe('updateTeamDefaults', () => {
  it('closes the door to the list, and sets the default set', async () => {
    await addUser('jefa', { login: 'ana' });
    expect(await updateTeamDefaults('jefa', { entrada: 'lista', porDefecto: 'lectura' })).toEqual({ entrada: 'lista', porDefecto: 'lectura' });
    expect(config.dashboard.allowedUsers).toEqual(['ana']);
    await expect(updateTeamDefaults('jefa', { porDefecto: 'dios' })).rejects.toThrow(/no existe/);
    expect((await readSettingsLog()).map((e) => e.what)).toEqual(['Usuarios · Permisos por defecto', 'Usuarios · Entrada', 'Usuarios · @ana']);
  });
});

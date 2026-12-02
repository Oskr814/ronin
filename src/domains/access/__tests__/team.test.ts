import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// The team, in the database (#831).
useTestDb(['team_members', 'team_settings', 'person_accounts', 'identity_accounts', 'users']);

vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();
  Object.assign(real.config.dashboard, { admins: [], allowedUsers: [] });

  return {
    ...real,
    taskEnvModel: () => undefined,
    taskEnvEffort: () => undefined,
    taskDefaultModel: (t: string) => (t === 'write-update' ? 'haiku' : undefined),
  };
});
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const sessionAccess = vi.fn();
vi.mock('../access.js', () => ({ sessionAccess: (...a: unknown[]) => sessionAccess(...a) }));
// Each repo's workspace (#713); none: default.
const inWorkspace = new Map<string, string>();
vi.mock('../workspace-scope.js', () => ({ repoWorkspaces: async () => inWorkspace }));

const { applyTeam, can, entryModeOf, permsFor, teamAccess, withTeam } = await import('../team.js');
const { config } = await import('@platform/config/config.js');
const mutable = config as unknown as { mode: string; githubLogin: string };

const SC = 'northwind/shoppingcart';
const BM = 'Contoso/contoso';
const write = (team: object) => withTeam((current) => Object.assign(current, structuredClone(team)));

beforeEach(() => {
  process.env.DASHBOARD_ADMINS = 'jefa';
  delete process.env.DASHBOARD_ALLOWED_USERS;
  mutable.mode = 'team';
  mutable.githubLogin = 'ronin-bot';
  sessionAccess.mockReset();
  inWorkspace.clear();
});

describe('permsFor', () => {
  it('gives a member without a choice everything but deploying, as before', () => {
    expect(permsFor({ people: {} }, 'ana', SC)).toEqual({ notas: true, aprobar: true, acciones: true, desplegar: false });
  });

  it("follows the repo's set, the default set, Personalizado as its nearest role (#713) and the deploy grant", () => {
    const team = {
      porDefecto: 'lectura' as const,
      people: { ana: { repos: { [SC]: { set: 'reuniones' as const, desplegar: true }, [BM]: { custom: { notas: false, aprobar: true, acciones: true } } } } },
    };
    expect(permsFor(team, 'ana', SC)).toEqual({ notas: true, aprobar: true, acciones: false, desplegar: true });
    expect(permsFor(team, 'ana', BM)).toEqual({ notas: true, aprobar: true, acciones: true, desplegar: false });
    expect(permsFor(team, 'luis', SC)).toEqual({ notas: false, aprobar: false, acciones: false, desplegar: false });
  });

  // #713: a role per workspace, a repo's own over it, and the workspace's default without one.
  it("takes the workspace's role for each of its repos, a repo's own over it, and the workspace's default without one", () => {
    const team = {
      porDefecto: 'todo' as const,
      workspaceDefaults: { contoso: 'lectura' as const },
      people: {
        ana: { workspaces: { contoso: { role: 'reuniones' as const, desplegar: true } }, repos: { [BM]: { role: 'todo' as const, desplegar: false } } },
        luis: { workspaces: { contoso: { role: 'ninguno' as const, desplegar: true } } },
        marta: {},
      },
    };

    const ana = [permsFor(team, 'ana', SC, 'contoso'), permsFor(team, 'ana', BM, 'contoso')];
    const others = [permsFor(team, 'luis', SC, 'contoso'), permsFor(team, 'marta', SC, 'contoso'), permsFor(team, 'marta', SC, 'default')];

    expect(ana).toEqual([
      { notas: true, aprobar: true, acciones: false, desplegar: true },
      { notas: true, aprobar: true, acciones: true, desplegar: false },
    ]);
    expect(others).toEqual([
      { notas: false, aprobar: false, acciones: false, desplegar: false },
      { notas: false, aprobar: false, acciones: false, desplegar: false },
      { notas: true, aprobar: true, acciones: true, desplegar: false },
    ]);
  });

  it('lets an admin do everything, from .env or from the team', () => {
    const team = { porDefecto: 'lectura' as const, people: { luis: { role: 'admin' as const } } };
    expect(permsFor(team, 'jefa', SC).desplegar).toBe(true);
    expect(permsFor(team, 'luis', SC)).toEqual({ notas: true, aprobar: true, acciones: true, desplegar: true });
  });
});

describe('applyTeam', () => {
  it("makes admins of .env's and the team's, and keeps the door as .env says until changed", () => {
    const target = { admins: [] as string[], allowedUsers: [] as string[] };
    process.env.DASHBOARD_ALLOWED_USERS = 'ana';
    const team = { people: { luis: { role: 'admin' as const }, marta: {} } };
    expect(entryModeOf(team)).toBe('lista');
    applyTeam(team, target);
    expect(target.admins).toEqual(['jefa', 'luis']);
    expect(target.allowedUsers).toEqual(['ana', 'luis', 'marta']);
    applyTeam({ ...team, entrada: 'github' }, target);
    expect(target.allowedUsers).toEqual([]);
  });
});

describe('teamAccess', () => {
  it("takes out the repos an admin hid and works out the rest's permissions", async () => {
    await write({ people: { ana: { repos: { [BM]: { hidden: true }, [SC]: { set: 'lectura' } } } } });
    sessionAccess.mockResolvedValue({
      admin: false,
      github: true,
      repos: [
        { repo: SC, permission: 'push' },
        { repo: BM, permission: 'push' },
      ],
    });
    const access = await teamAccess({ login: 'ana', token: 't' }, []);
    expect(access.repos).toEqual([{ repo: SC, permission: 'push', perms: { notas: false, aprobar: false, acciones: false, desplegar: false } }]);
    expect(can(access, SC, 'acciones')).toBe(false);
    expect(can(access, BM, 'notas')).toBe(false);
    expect(sessionAccess.mock.calls[0][2]).toEqual(['jefa']);
  });

  // #713: a role of none in a workspace takes its repos out, though GitHub gives them.
  it('takes out the repos of a workspace where their role is none, and a repo where its own is', async () => {
    inWorkspace.set(SC, 'contoso');
    await write({
      workspaceDefaults: { contoso: 'ninguno' },
      people: { ana: { workspaces: { contoso: { role: 'lectura' } } }, luis: { repos: { [BM]: { role: 'ninguno' } } } },
    });
    sessionAccess.mockResolvedValue({
      admin: false,
      github: true,
      repos: [
        { repo: SC, permission: 'push' },
        { repo: BM, permission: 'push' },
      ],
    });

    const ana = await teamAccess({ login: 'ana', token: 't' }, []);
    const luis = await teamAccess({ login: 'luis', token: 't' }, []);

    expect(ana.repos.map((r) => [r.repo, r.perms?.notas])).toEqual([
      [SC, false],
      [BM, true],
    ]);
    expect(luis.repos).toEqual([]);
  });

  it("gives someone without their GitHub account the repos of a workspace an admin gave them, but not its default's", async () => {
    inWorkspace.set(SC, 'contoso');
    await write({ people: { ana: { workspaces: { contoso: { role: 'reuniones' } } } } });
    sessionAccess.mockResolvedValue({ admin: false, github: false, repos: [] });
    const entries = [SC, BM].map((productRepo) => ({ productRepo, productRepoPath: '/x' }));

    const access = await teamAccess({ login: 'ana', token: '' }, entries);

    expect(access.repos).toEqual([{ repo: SC, permission: 'dado-en-ronin', perms: { notas: true, aprobar: true, acciones: false, desplegar: false } }]);
  });

  // #617: without their GitHub account connected, what an admin gave them.
  it('gives someone without their GitHub account the repos an admin gave them, and only those', async () => {
    await write({ people: { ana: { repos: { [SC]: { set: 'reuniones' }, [BM]: { set: 'todo', hidden: true } } } } });
    sessionAccess.mockResolvedValue({ admin: false, github: false, repos: [] });
    const entries = [SC, BM, 'northwind/otro'].map((productRepo) => ({ productRepo, productRepoPath: '/x' }));

    const access = await teamAccess({ login: 'ana', token: '' }, entries);

    expect(access.repos).toEqual([{ repo: SC, permission: 'dado-en-ronin', perms: { notas: true, aprobar: true, acciones: false, desplegar: false } }]);
  });

  // #503: the dashboard is the dev's own, and Cuentas de Claude, where its token goes, an admin's.
  it('makes the dev admin of their own dashboard in personal mode', async () => {
    mutable.mode = 'personal';
    mutable.githubLogin = 'Ana-Dev';
    delete process.env.DASHBOARD_ADMINS;
    sessionAccess.mockResolvedValue({ admin: true, repos: [{ repo: SC, permission: 'admin-del-tablero' }] });

    await teamAccess({ login: 'ana-dev', token: 't' }, []);

    expect(sessionAccess.mock.calls[0][2]).toEqual(['ana-dev']);
  });

  it("makes no admin of ronin's account on a team's", async () => {
    delete process.env.DASHBOARD_ADMINS;
    sessionAccess.mockResolvedValue({ admin: false, repos: [] });

    await teamAccess({ login: 'ronin-bot', token: 't' }, []);

    expect(sessionAccess.mock.calls[0][2]).toEqual([]);
  });

  it("asks GitHub with the team's admins too", async () => {
    await write({ people: { luis: { role: 'admin' } } });
    sessionAccess.mockResolvedValue({ admin: true, repos: [{ repo: SC, permission: 'admin-del-tablero' }] });
    const access = await teamAccess({ login: 'luis', token: 't' }, []);
    expect(sessionAccess.mock.calls[0][2]).toEqual(['jefa', 'luis']);
    expect(can(access, SC, 'desplegar')).toBe(true);
  });
});

describe('can', () => {
  it('keeps the old rule without permissions worked out: everything but deploying', () => {
    const access = { admin: false, repos: [{ repo: SC, permission: 'triage' as const }] };
    expect(can(access, SC, 'acciones')).toBe(true);
    expect(can(access, SC, 'desplegar')).toBe(false);
    expect(can(access, BM, 'notas')).toBe(false);
  });
});

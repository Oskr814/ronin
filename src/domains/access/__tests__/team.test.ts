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
// Each repo's workspace (#713); none: default.
const inWorkspace = new Map<string, string>();
vi.mock('../workspace-scope.js', () => ({ repoWorkspaces: async () => inWorkspace }));

const { applyTeam, can, permsFor, teamAccess } = await import('../team.js');
const { seedTeam } = await import('../testing.js');
const { config } = await import('@platform/config/config.js');
const mutable = config as unknown as { mode: string; githubLogin: string };

const SC = 'northwind/shoppingcart';
const BM = 'Contoso/contoso';
const write = seedTeam;

beforeEach(() => {
  process.env.DASHBOARD_ADMINS = 'jefa';
  mutable.mode = 'team';
  mutable.githubLogin = 'ronin-bot';
  inWorkspace.clear();
});

describe('permsFor', () => {
  it('gives a member without a choice everything but deploying, as before', () => {
    expect(permsFor({ people: {}, workspaceDefaults: {} }, 'ana', SC)).toEqual({ notas: true, aprobar: true, acciones: true, desplegar: false });
  });

  it("follows the repo's role, the workspace's default and the deploy grant", () => {
    const team = {
      workspaceDefaults: { '': 'lectura' as const },
      people: { ana: { repos: { [SC]: { role: 'reuniones' as const, desplegar: true }, [BM]: { role: 'todo' as const } } } },
    };

    const perms = [permsFor(team, 'ana', SC), permsFor(team, 'ana', BM), permsFor(team, 'luis', SC)];

    expect(perms).toEqual([
      { notas: true, aprobar: true, acciones: false, desplegar: true },
      { notas: true, aprobar: true, acciones: true, desplegar: false },
      { notas: false, aprobar: false, acciones: false, desplegar: false },
    ]);
  });

  // #713: a role per workspace, a repo's own over it, and the workspace's default without one.
  it("takes the workspace's role for each of its repos, a repo's own over it, and the workspace's default without one", () => {
    const team = {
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
    const team = { workspaceDefaults: { '': 'lectura' as const }, people: { luis: { role: 'admin' as const } } };
    expect(permsFor(team, 'jefa', SC).desplegar).toBe(true);
    expect(permsFor(team, 'luis', SC)).toEqual({ notas: true, aprobar: true, acciones: true, desplegar: true });
  });
});

describe('applyTeam', () => {
  it("makes admins of .env's and the team's, and lets in the team and nobody else (#834)", () => {
    const target = { admins: [] as string[], allowedUsers: [] as string[] };
    process.env.DASHBOARD_ALLOWED_USERS = 'ana';
    const team = { people: { luis: { role: 'admin' as const }, marta: {} }, workspaceDefaults: {} };

    applyTeam(team, target);
    delete process.env.DASHBOARD_ALLOWED_USERS;

    expect(target.admins).toEqual(['jefa', 'luis']);
    expect(target.allowedUsers).toEqual(['luis', 'marta']);
  });
});

describe('teamAccess', () => {
  const entries = (...repos: string[]) => repos.map((productRepo) => ({ productRepo, productRepoPath: '/x' }));

  it("takes out the repos an admin hid and works out the rest's permissions", async () => {
    await write({ people: { ana: { repos: { [BM]: { role: 'ninguno' }, [SC]: { role: 'lectura' } } } } });

    const access = await teamAccess({ login: 'ana' }, entries(SC, BM));

    expect(access.repos).toEqual([{ repo: SC, role: 'lectura', perms: { notas: false, aprobar: false, acciones: false, desplegar: false } }]);
    expect(can(access, SC, 'acciones')).toBe(false);
    expect(can(access, BM, 'notas')).toBe(false);
  });

  // #713: a role of none in a workspace takes its repos out.
  it('takes out the repos of a workspace where their role is none, and a repo where its own is', async () => {
    inWorkspace.set(SC, 'contoso');
    await write({
      workspaceDefaults: { contoso: 'ninguno' },
      people: { ana: { workspaces: { contoso: { role: 'lectura' } } }, luis: { repos: { [BM]: { role: 'ninguno' } } } },
    });

    const ana = await teamAccess({ login: 'ana' }, entries(SC, BM));
    const luis = await teamAccess({ login: 'luis' }, entries(SC, BM));

    expect(ana.repos.map((r) => [r.repo, r.role, r.perms?.notas])).toEqual([
      [SC, 'lectura', false],
      [BM, 'todo', true],
    ]);
    expect(luis.repos).toEqual([]);
  });

  // #834: only ronin's roles count, with or without a GitHub account.
  it("gives a member the repos of each workspace by its role, its default's too", async () => {
    inWorkspace.set(SC, 'contoso');
    inWorkspace.set(BM, 'fabrikam');
    await write({ workspaceDefaults: { fabrikam: 'reuniones' }, people: { ana: {} } });

    const access = await teamAccess({ login: 'ana' }, entries(SC, BM));

    expect(access.repos.map((r) => [r.repo, r.role])).toEqual([
      [SC, 'todo'],
      [BM, 'reuniones'],
    ]);
  });

  // #503: the dashboard is the dev's own, and Cuentas de Claude, where its token goes, an admin's.
  it('makes the dev admin of their own dashboard in personal mode', async () => {
    mutable.mode = 'personal';
    // With an App, ronin's account is its bot's (#1393): that one administers nothing.
    mutable.githubLogin = 'ronin-de-ana[bot]';
    Object.assign(config, { ownerLogin: 'Ana-Dev' });
    delete process.env.DASHBOARD_ADMINS;

    const access = await teamAccess({ login: 'ana-dev' }, entries(SC));
    const bot = await teamAccess({ login: 'ronin-de-ana[bot]' }, entries(SC));
    Object.assign(config, { ownerLogin: '' });

    expect([access.admin, bot.admin]).toEqual([true, false]);
  });

  it("makes no admin of ronin's account on a team's", async () => {
    delete process.env.DASHBOARD_ADMINS;

    const access = await teamAccess({ login: 'ronin-bot' }, entries(SC));

    expect(access.admin).toBe(false);
  });

  it("gives the team's admins every repo, with every permission", async () => {
    await write({ people: { luis: { role: 'admin' } } });

    const access = await teamAccess({ login: 'luis' }, entries(SC, BM));

    expect(access.admin).toBe(true);
    expect(access.repos.map((r) => r.repo)).toEqual([SC, BM]);
    expect(can(access, SC, 'desplegar')).toBe(true);
  });
});

describe('can', () => {
  it('keeps the old rule without permissions worked out: everything but deploying', () => {
    const access = { admin: false, repos: [{ repo: SC, role: 'todo' as const }] };
    expect(can(access, SC, 'acciones')).toBe(true);
    expect(can(access, SC, 'desplegar')).toBe(false);
    expect(can(access, BM, 'notas')).toBe(false);
  });
});

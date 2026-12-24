import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// Ajustes, their record and the team, in the database (#831).
useTestDb([
  'settings',
  'task_settings',
  'claude_account_plans',
  'settings_log',
  'team_members',
  'team_settings',
  'person_accounts',
  'identity_accounts',
  'users',
]);

const config = vi.hoisted(() => ({
  notifyTo: 'jefa@x.com',
  dashboard: { sessionDays: 7, githubTtlSeconds: 60, url: 'https://tablero' },
  portal: { dailyLimit: 5, sessionDays: 30, url: 'https://portal' },
}));
vi.mock('@platform/config/config.js', () => ({
  config,
  taskEnvModel: () => undefined,
  taskEnvEffort: () => undefined,
  taskDefaultModel: (t: string) => (t === 'write-update' ? 'haiku' : undefined),
  taskDefaultEffort: (t: string) => (t === 'portal-interview' ? 'low' : undefined),
}));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
// The workspace's Linear, by the issues contract.
const planning = vi.fn();
vi.mock('@platform/integrations/registry/registry.js', async (original) => ({
  ...(await original<object>()),
  connectionRegistry: () => ({ resolve: async () => ({ planning: () => planning() }) }),
}));

const { getDb } = await import('@platform/db/db.js');
const { SettingsError, settingsPageView, readSettingsLog, setValue } = await import('../settings.js');
const { linearTeams } = await import('../tracker-people.js');
const { saveNotifications, saveProfile } = await import('@domains/access/profile.js');
const { seedTeam } = await import('@domains/access/testing.js');
const { readSettings } = await import('@platform/config/settings-store.js');

const SC = { productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/sc' };
const BM = { productRepo: 'Contoso/contoso', productRepoPath: '/tmp/bm' };

beforeEach(() => {
  config.portal.dailyLimit = 5;
  planning.mockResolvedValue({
    projects: [],
    cycles: [],
    people: [
      { id: 'u2', name: 'Luis Castro' },
      { id: 'u1', name: 'Ana Rivera' },
    ],
  });
});

describe('setValue', () => {
  it('saves a value, applies it to config right away and records it', async () => {
    const out = (await setValue('admin1', { key: 'portal.dailyLimit', value: 8 })) as { setting: { value: number; source: string } };
    expect(out.setting).toMatchObject({ value: 8, source: 'tablero' });
    expect(config.portal.dailyLimit).toBe(8);
    expect(await readSettings()).toEqual({ values: { 'portal.dailyLimit': 8 } });
    expect(await readSettingsLog()).toEqual([
      expect.objectContaining({ login: 'admin1', what: 'General · portal.dailyLimit', from: '5 (por defecto)', to: '8' }),
    ]);
  });

  it('goes back to the default with null, and records that too', async () => {
    await setValue('admin1', { key: 'portal.dailyLimit', value: 8 });
    await setValue('admin1', { key: 'portal.dailyLimit', value: null });
    expect(config.portal.dailyLimit).toBe(5);
    const [last] = await readSettingsLog();
    expect(last).toMatchObject({ from: '8', to: '5 (por defecto)' });
  });

  it('refuses an unknown setting or a value out of range, and saves nothing', async () => {
    await expect(setValue('admin1', { key: 'DASHBOARD_SESSION_SECRET', value: 1 })).rejects.toBeInstanceOf(SettingsError);
    await expect(setValue('admin1', { key: 'portal.dailyLimit', value: 500 })).rejects.toThrow(/entre 0 y 100/);
    expect(await readSettingsLog()).toEqual([]);
  });

  it("records nothing when the value didn't change", async () => {
    await setValue('admin1', { key: 'portal.dailyLimit', value: 8 });
    await setValue('admin1', { key: 'portal.dailyLimit', value: 8 });
    expect(await readSettingsLog()).toHaveLength(1);
  });
});

describe('saveProfile', () => {
  // SC's workspace has its Linear team chosen; the other repo isn't in one.
  beforeEach(async () => {
    const db = getDb();
    const { id: connectionId } = await db
      .insertInto('connections')
      .values({ integration: 'linear', name: 'Linear · Northwind', roles: ['issues'], credential_kind: 'api_key', config: '{"org":"northwind"}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    const { id: workspace } = await db
      .insertInto('workspaces')
      .values({
        slug: 'northwind',
        name: 'Northwind',
        issues_scope: JSON.stringify({ linear: { connectionId, teamId: 't1', teamKey: 'ENG', teamName: 'Ingeniería' } }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.insertInto('projects').values({ workspace_id: workspace, repo: SC.productRepo, config: '{}' }).execute();
  });

  afterEach(async () => {
    const db = getDb();
    await db.deleteFrom('projects').where('repo', '=', SC.productRepo).execute();
    await db.deleteFrom('workspaces').where('slug', '=', 'northwind').execute();
    await db.deleteFrom('connections').where('name', '=', 'Linear · Northwind').execute();
  });

  it("saves the person's name and who they are in Linear, never their email: an admin changes it (#663)", async () => {
    const teams = await linearTeams([SC, BM]);
    expect(teams).toEqual([
      {
        key: 'northwind',
        name: 'Northwind',
        repos: [SC.productRepo],
        team: 'ENG',
        workspace: 'northwind',
        people: [
          { id: 'u1', name: 'Ana Rivera' },
          { id: 'u2', name: 'Luis Castro' },
        ],
      },
    ]);

    await saveProfile('ana-dev', { name: ' Ana Rivera ', linear: { key: 'northwind', id: 'u1' } }, { linear: teams });
    const refused = saveProfile('ana-dev', { email: 'persona@gmail.com' }, { linear: teams });

    await expect(refused).rejects.toThrow(/lo cambia un administrador/);
    const view = (await settingsPageView('ana-dev', false, [SC])) as { perfil: unknown; valores?: unknown };
    expect(view.perfil).toEqual({ name: 'Ana Rivera', linear: { northwind: { id: 'u1', name: 'Ana Rivera' } } });
    expect(view.valores).toBeUndefined();
    expect((await readSettingsLog()).map((e) => e.what)).toEqual(['Perfil · Linear de Northwind', 'Perfil · nombre']);
  });

  it("refuses a bad email, or someone who isn't in the team", async () => {
    const teams = await linearTeams([SC]);
    await expect(saveProfile('ana-dev', { linear: { key: 'northwind', id: 'u9' } }, { linear: teams })).rejects.toThrow(/equipo de Linear/);
    await expect(saveProfile('ana-dev', { linear: { repo: BM.productRepo, id: 'u1' } }, { linear: teams })).rejects.toThrow(/no tiene Linear/);
  });

  it('clears a field with an empty string', async () => {
    await saveProfile('ana-dev', { name: 'Ana' }, {});
    await saveProfile('ana-dev', { name: '' }, {});
    expect((await settingsPageView('ana-dev', false, [])) as { perfil: unknown }).toMatchObject({ perfil: {} });
  });
});

describe('settingsPageView', () => {
  it('gives an admin the settings of General, with where each comes from', async () => {
    await setValue('admin1', { key: 'dashboard.sessionDays', value: 14 });
    const view = (await settingsPageView('admin1', true, [])) as { valores: Array<{ key: string; source: string; value: number }> };
    expect(view.valores.find((s) => s.key === 'dashboard.sessionDays')).toMatchObject({ value: 14, source: 'tablero' });
    expect(view.valores.find((s) => s.key === 'portal.dailyLimit')).toMatchObject({ value: 5, source: 'defecto' });
  });
});

describe('saveNotifications', () => {
  it("saves the person's choice in a repo they see, starting from their defaults, and records it", async () => {
    const sc = { ...SC, portal: { name: 'Northwind', apps: {}, notifyTo: ['persona@gmail.com'] } };
    await seedTeam({ people: { 'ana-dev': { email: 'persona@gmail.com' } } });
    let view = (await settingsPageView('ana-dev', false, [sc])) as { notificaciones: Array<{ events: string[]; chosen: boolean }> };
    expect(view.notificaciones[0]).toMatchObject({ events: ['pedido-equipo', 'pedido-revisar', 'pedido-prioritario', 'reunion'], chosen: false });
    const out = (await saveNotifications('ana-dev', { repo: sc.productRepo, event: 'reunion', on: false }, [sc])) as typeof view;
    expect(out.notificaciones[0]).toMatchObject({ events: ['pedido-equipo', 'pedido-revisar', 'pedido-prioritario'], chosen: true });
    await expect(saveNotifications('ana-dev', { repo: BM.productRepo, event: 'bloqueo', on: true }, [sc])).rejects.toThrow(/no está entre los que ves/);
    await expect(saveNotifications('ana-dev', { repo: sc.productRepo, event: 'todo', on: true }, [sc])).rejects.toThrow(/no existe/);
    expect((await readSettingsLog())[0]).toMatchObject({ what: `Notificaciones · ${sc.productRepo} · propuestas de una reunión`, from: 'sí', to: 'no' });
  });
});

describe('setValue of other kinds', () => {
  it('takes a switch and a text, and checks each', async () => {
    await setValue('admin1', { key: 'preview.prepareData', value: false });
    await setValue('admin1', { key: 'explore.nightWindow', value: ' 02:00-05:00 ' });

    expect(config).toMatchObject({ previewPrepareData: false, exploreNightWindow: '02:00-05:00' });
    await expect(setValue('admin1', { key: 'explore.nightWindow', value: 'de noche' })).rejects.toThrow(/HH:MM/);
    await expect(setValue('admin1', { key: 'explore.timezone', value: 'Marte/Olympus' })).rejects.toThrow(/zona horaria/);
    expect((await readSettingsLog())[0]).toMatchObject({ what: 'Exploración · explore.nightWindow', to: '02:00-05:00' });
  });

  it('refuses what went back to the code (#840)', async () => {
    await expect(setValue('admin1', { key: 'agent.model', value: 'sonnet' })).rejects.toThrow(/no existe/);
    await expect(setValue('admin1', { key: 'retry.e2e', value: 3 })).rejects.toThrow(/no existe/);
  });
});

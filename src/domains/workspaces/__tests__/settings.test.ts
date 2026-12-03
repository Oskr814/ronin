import { describe, it, expect, vi, beforeEach } from 'vitest';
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
const teamPeople = vi.fn();
vi.mock('@platform/linear/linear-api.js', () => ({
  linearKey: (entry: { linear?: unknown }) => (entry.linear ? 'lin_key' : null),
  teamPeople: (...a: unknown[]) => teamPeople(...a),
}));

const { SettingsError, settingsPageView, linearTeams, readSettingsLog, saveNotifications, saveProfile, setTask, setValue } = await import('../settings.js');
const { withTeam } = await import('@domains/access/team.js');
const { readSettings } = await import('@platform/config/settings-store.js');

const SC = { productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/sc', linear: { apiKeyEnv: 'LINEAR_API_KEY_X' } };
const BM = { productRepo: 'Contoso/contoso', productRepoPath: '/tmp/bm' };

beforeEach(() => {
  config.portal.dailyLimit = 5;
  delete process.env.PORTAL_DAILY_LIMIT;
  teamPeople.mockResolvedValue({
    team: 'ENG',
    workspace: 'northwind',
    people: [
      { id: 'u1', name: 'Ana Rivera' },
      { id: 'u2', name: 'Luis Castro' },
    ],
  });
});

describe('setValue', () => {
  it('saves a value, applies it to config right away and records it', async () => {
    process.env.PORTAL_DAILY_LIMIT = '5';
    const out = (await setValue('admin1', { key: 'portal.dailyLimit', value: 8 })) as { setting: { value: number; source: string } };
    expect(out.setting).toMatchObject({ value: 8, source: 'tablero' });
    expect(config.portal.dailyLimit).toBe(8);
    expect(await readSettings()).toEqual({ values: { 'portal.dailyLimit': 8 } });
    expect(await readSettingsLog()).toEqual([expect.objectContaining({ login: 'admin1', what: 'General · portal.dailyLimit', from: '5 (.env)', to: '8' })]);
  });

  it("goes back to .env's with null, and records that too", async () => {
    process.env.PORTAL_DAILY_LIMIT = '5';
    await setValue('admin1', { key: 'portal.dailyLimit', value: 8 });
    await setValue('admin1', { key: 'portal.dailyLimit', value: null });
    expect(config.portal.dailyLimit).toBe(5);
    const [last] = await readSettingsLog();
    expect(last).toMatchObject({ from: '8', to: '5 (.env)' });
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
  it("saves the person's name and who they are in Linear, never their email: an admin changes it (#663)", async () => {
    const teams = await linearTeams([SC, BM]);
    expect(teams).toEqual([expect.objectContaining({ key: SC.productRepo, repos: [SC.productRepo], team: 'ENG' })]);

    await saveProfile('ana-dev', { name: ' Ana Rivera ', linear: { key: SC.productRepo, id: 'u1' } }, teams);
    const refused = saveProfile('ana-dev', { email: 'persona@gmail.com' }, teams);

    await expect(refused).rejects.toThrow(/lo cambia un administrador/);
    const view = (await settingsPageView('ana-dev', false, [SC])) as { perfil: unknown; valores?: unknown };
    expect(view.perfil).toEqual({ name: 'Ana Rivera', linear: { [SC.productRepo]: { id: 'u1', name: 'Ana Rivera' } } });
    expect(view.valores).toBeUndefined();
    expect((await readSettingsLog()).map((e) => e.what)).toEqual([`Perfil · Linear de ${SC.productRepo}`, 'Perfil · nombre']);
  });

  it("refuses a bad email, or someone who isn't in the team", async () => {
    const teams = await linearTeams([SC]);
    await expect(saveProfile('ana-dev', { linear: { repo: SC.productRepo, id: 'u9' } }, teams)).rejects.toThrow(/equipo de Linear/);
    await expect(saveProfile('ana-dev', { linear: { repo: BM.productRepo, id: 'u1' } }, teams)).rejects.toThrow(/no tiene Linear/);
  });

  it('clears a field with an empty string', async () => {
    await saveProfile('ana-dev', { name: 'Ana' }, []);
    await saveProfile('ana-dev', { name: '' }, []);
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
    await withTeam((team) => {
      team.people['ana-dev'] = { email: 'persona@gmail.com' };
    });
    let view = (await settingsPageView('ana-dev', false, [sc])) as { notificaciones: Array<{ events: string[]; chosen: boolean }> };
    expect(view.notificaciones[0]).toMatchObject({ events: ['pedido-equipo', 'pedido-revisar', 'pedido-prioritario', 'reunion'], chosen: false });
    const out = (await saveNotifications('ana-dev', { repo: sc.productRepo, event: 'reunion', on: false }, [sc])) as typeof view;
    expect(out.notificaciones[0]).toMatchObject({ events: ['pedido-equipo', 'pedido-revisar', 'pedido-prioritario'], chosen: true });
    await expect(saveNotifications('ana-dev', { repo: BM.productRepo, event: 'bloqueo', on: true }, [sc])).rejects.toThrow(/no está entre los que ves/);
    await expect(saveNotifications('ana-dev', { repo: sc.productRepo, event: 'todo', on: true }, [sc])).rejects.toThrow(/no existe/);
    expect((await readSettingsLog())[0]).toMatchObject({ what: `Notificaciones · ${sc.productRepo} · propuestas de una reunión`, from: 'sí', to: 'no' });
  });
});

describe('setTask', () => {
  it('gives a task type its own model, applies it and records it; null goes back', async () => {
    const out = (await setTask('admin1', { task: 'write-update', model: 'sonnet' })) as {
      tareas: Array<{ task: string; model: string; defaultModel: string | null }>;
    };
    expect(out.tareas.find((t) => t.task === 'write-update')).toMatchObject({ model: 'sonnet', defaultModel: 'haiku' });
    expect((config as unknown as { taskOverrides: unknown }).taskOverrides).toEqual({ 'write-update': { model: 'sonnet' } });
    await setTask('admin1', { task: 'write-update', model: null });
    expect((config as unknown as { taskOverrides: unknown }).taskOverrides).toEqual({});
    await expect(setTask('admin1', { task: 'otra', model: 'opus' })).rejects.toThrow(/tipo de tarea/);
    await expect(setTask('admin1', { task: 'plan', model: 'gpt' })).rejects.toThrow(/modelo/);
    expect((await readSettingsLog()).map((e) => `${e.what}: ${e.from} → ${e.to}`)).toEqual([
      'Agentes · write-update · modelo: sonnet → sin elegir',
      'Agentes · write-update · modelo: sin elegir → sonnet',
    ]);
  });
});

describe('setValue of other kinds', () => {
  it('takes a switch, a list and a text, and checks each', async () => {
    await setValue('admin1', { key: 'explore.publishEvidence', value: false });
    await setValue('admin1', { key: 'agent.model', value: 'sonnet' });
    await setValue('admin1', { key: 'explore.nightWindow', value: ' 02:00-05:00 ' });
    expect(config).toMatchObject({ explorePublishEvidence: false, agentModel: 'sonnet', exploreNightWindow: '02:00-05:00' });
    await expect(setValue('admin1', { key: 'explore.nightWindow', value: 'de noche' })).rejects.toThrow(/HH:MM/);
    await expect(setValue('admin1', { key: 'explore.timezone', value: 'Marte/Olympus' })).rejects.toThrow(/zona horaria/);
    await expect(setValue('admin1', { key: 'agent.model', value: 'gpt' })).rejects.toThrow(/uno de/);
    await setValue('admin1', { key: 'agent.taskTimeoutMinutes', value: 45 });
    expect((config as unknown as { agentTaskTimeoutMs: number }).agentTaskTimeoutMs).toBe(45 * 60_000);
    expect((await readSettingsLog())[0]).toMatchObject({ what: 'Agentes · agent.taskTimeoutMinutes', to: '45' });
  });
});

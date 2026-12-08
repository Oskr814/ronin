import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// The settings, the plans, the tokens and the quotas, in the database (#831).
const db = useTestDb(['quotas', 'settings', 'task_settings', 'claude_account_plans', 'settings_log', 'claude_account_tokens']);

vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();
  Object.assign(real.config, { connectionsKey: 'clave-de-las-conexiones' });
  Object.assign(real.config.dashboard, { sessionSecret: 'secreto-de-prueba' });

  return { ...real, taskEnvModel: () => undefined, taskEnvEffort: () => undefined, taskDefaultModel: () => undefined, taskDefaultEffort: () => undefined };
});
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const workers = vi.hoisted(() => ({ launched: [] as Array<[string, unknown]> }));
vi.mock('@platform/workers/worker-launch.js', () => ({
  launchWorker: (name: string, request: unknown) => {
    workers.launched.push([name, request]);
    return undefined;
  },
}));
const usage = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('@platform/claude/claude-usage.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/claude/claude-usage.js')>()),
  listUsage: async () => usage.list,
}));

const { config } = await import('@platform/config/config.js');
const { readSettingsLog } = await import('../settings.js');
const { readSettings, updateSettings } = await import('@platform/config/settings-store.js');
const { seedWorkspace } = await import('@domains/workspaces/testing.js');
const { accountsView, probeAccountQuota, removeAccountToken, setAccountPlan, setAccountToken } = await import('../claude-accounts.js');
const { claudeAccountToken } = await import('@platform/claude/claude-tokens.js');
const { recordClaudeQuota } = await import('@platform/integrations/claude/quota.js');

const ENTRIES = [
  { productRepo: 'northwind/shoppingcart', productRepoPath: '/sc', claudeConfigDir: '/home/x/.claude-northwind' },
  { productRepo: 'northwind/backoffice', productRepoPath: '/bo', claudeConfigDir: '/home/x/.claude-northwind' },
  { productRepo: 'Contoso/contoso', productRepoPath: '/bm', claudeConfigDir: '/home/x/.claude-contoso' },
];
const set = (account: string, body: Record<string, unknown>) => setAccountPlan('jefa', account, body, ENTRIES);
const plan = async (account: string) => (await accountsView(ENTRIES)).cuentas.find((c) => c.account === account)!.plan;
const saved = () => readSettings();

// Each account's connection, as the API makes them when it starts: a token goes in it.
beforeAll(() => seedWorkspace(db(), ENTRIES));

beforeEach(async () => {
  usage.list = [];
  workers.launched = [];
  await db().updateTable('connections').set({ credential_sealed: null }).execute();
});

describe('accountsView', () => {
  it('lists each account of repos.json with its repos, plus the ones with usage only, and counts an unset one as Max 5×', async () => {
    usage.list = [
      {
        account: 'northwind',
        claudeConfigDir: '/home/x/.claude-northwind',
        measuredAt: '2026-10-20T10:00:00Z',
        sevenDay: { utilization: 0.4, resetsAt: '2026-10-23T00:00:00Z' },
      },
      { account: 'vieja', claudeConfigDir: '/home/x/.claude-vieja', measuredAt: '2026-10-01T10:00:00Z' },
    ];
    const { cuentas, plans } = await accountsView(ENTRIES);
    expect(cuentas.map((c) => [c.account, c.repos])).toEqual([
      ['contoso', ['Contoso/contoso']],
      ['northwind', ['northwind/shoppingcart', 'northwind/backoffice']],
      ['vieja', []],
    ]);
    expect(cuentas[1]).toMatchObject({
      claudeConfigDir: '/home/x/.claude-northwind',
      plan: { plan: 'max5', name: 'Max 5×', priceUsd: 100, source: 'defecto' },
      usage: { sevenDay: { utilization: 0.4 } },
    });
    expect(cuentas[0].usage).toBeNull();
    expect(plans.map((p) => p.name)).toEqual(['Pro', 'Max 5×', 'Max 20×', 'Team', 'Enterprise', 'Otro']);
  });

  // #508: with its state in the quota registry.
  it("gives each account's quota: out until the window that ran out resets", async () => {
    const resetsAt = new Date(Date.now() + 86_400_000).toISOString();
    const northwind = {
      account: 'northwind',
      claudeConfigDir: '/home/x/.claude-northwind',
      measuredAt: new Date().toISOString(),
      limitHitAt: new Date().toISOString(),
      limitResetAt: resetsAt,
      limitWindow: 'seven_day' as const,
    };
    usage.list = [northwind];
    await recordClaudeQuota(northwind);

    const { cuentas } = await accountsView(ENTRIES);

    expect(cuentas.find((c) => c.account === 'northwind')?.quota).toEqual({ state: 'exhausted', resetAt: resetsAt, window: 'seven_day' });
    expect(cuentas.find((c) => c.account === 'contoso')?.quota).toBeNull();
  });

  it("names a repo without claudeConfigDir after Claude Code's default account", async () => {
    expect((await accountsView([{ productRepo: 'a/b', productRepoPath: '/b' }])).cuentas).toContainEqual(
      expect.objectContaining({ account: 'default', claudeConfigDir: '', repos: ['a/b'] }),
    );
  });
});

describe('setAccountPlan', () => {
  it('saves a plan with its list price, and records the change', async () => {
    await set('contoso', { plan: 'pro' });
    expect(await plan('contoso')).toEqual({ plan: 'pro', name: 'Pro', priceUsd: 20, source: 'tablero' });
    expect((await saved()).accounts).toEqual({ contoso: { plan: 'pro' } });
    expect((await readSettingsLog()).map((e) => `${e.what}: ${e.from} → ${e.to}`)).toEqual([
      'Cuentas de Claude · contoso · precio al mes: $100 → $20',
      'Cuentas de Claude · contoso · plan: Max 5× (por defecto) → Pro',
    ]);
  });

  it('keeps a price typed by hand, and a plan without a list price keeps the one there was', async () => {
    await set('northwind', { priceUsd: 90 });
    expect(await plan('northwind')).toMatchObject({ plan: 'max5', priceUsd: 90, source: 'tablero' });
    await set('northwind', { plan: 'team' });
    expect(await plan('northwind')).toMatchObject({ plan: 'team', name: 'Team', priceUsd: 90 });
    await set('northwind', { plan: 'max20' });
    expect(await plan('northwind')).toMatchObject({ plan: 'max20', priceUsd: 200 });
    expect((await saved()).accounts?.northwind).toEqual({ plan: 'max20' });
  });

  it('goes back to the default with plan null', async () => {
    await set('northwind', { plan: 'pro' });
    await set('northwind', { plan: null });
    expect(await plan('northwind')).toMatchObject({ plan: 'max5', priceUsd: 100, source: 'defecto' });
    expect((await saved()).accounts ?? {}).toEqual({});
  });

  it("doesn't touch the other settings", async () => {
    await updateSettings('jefa', (file) => {
      file.values['tick.concurrency'] = 4;
      file.tasks = { plan: { model: 'sonnet' } };
    });
    await set('contoso', { plan: 'pro' });
    expect(await saved()).toEqual({ values: { 'tick.concurrency': 4 }, tasks: { plan: { model: 'sonnet' } }, accounts: { contoso: { plan: 'pro' } } });
  });

  it('refuses an unknown account, plan or price, and saves nothing', async () => {
    await expect(set('otra', { plan: 'pro' })).rejects.toMatchObject({ status: 404 });
    await expect(set('contoso', { plan: 'gratis' })).rejects.toThrow(/Pro, Max 5×/);
    await expect(set('contoso', { priceUsd: -1 })).rejects.toThrow(/entre 0/);
    await expect(set('contoso', { priceUsd: '20' })).rejects.toThrow(/entre 0/);
    await expect(set('contoso', {})).rejects.toThrow(/Falta/);
    expect(await readSettingsLog()).toEqual([]);
  });

  it('records nothing when nothing changed', async () => {
    await set('contoso', { plan: 'pro' });
    await set('contoso', { plan: 'pro' });
    expect(await readSettingsLog()).toHaveLength(2);
  });
});

describe("an account's token", () => {
  const TOKEN = 'sk-ant-oat01-inventado_123-abc';
  const view = async (account: string) => (await accountsView(ENTRIES)).cuentas.find((c) => c.account === account)!;

  it('keeps it sealed, and shows only that there is one', async () => {
    const { cuenta } = await setAccountToken('jefa', 'contoso', { token: `  ${TOKEN}\n` }, ENTRIES);

    expect(cuenta.tokenSet).toBe(true);
    expect(JSON.stringify(await accountsView(ENTRIES))).not.toContain(TOKEN);
    expect(JSON.stringify(await db().selectFrom('connections').selectAll().execute())).not.toContain(TOKEN);
    expect(await claudeAccountToken('contoso')).toBe(TOKEN);
    expect((await view('northwind')).tokenSet).toBe(false);
    expect((await readSettingsLog()).map((e) => `${e.what}: ${e.from} → ${e.to}`)).toEqual(['Cuentas de Claude · contoso · token: sin token → conectada']);
  });

  it('takes it out, and records it', async () => {
    await setAccountToken('jefa', 'contoso', { token: TOKEN }, ENTRIES);

    const { cuenta } = await removeAccountToken('jefa', 'contoso', ENTRIES);

    expect(cuenta.tokenSet).toBe(false);
    expect(await claudeAccountToken('contoso')).toBeNull();
    expect((await readSettingsLog())[0]).toMatchObject({ what: 'Cuentas de Claude · contoso · token', from: 'conectada', to: 'sin token' });
  });

  it("doesn't open one sealed with another secret", async () => {
    await setAccountToken('jefa', 'contoso', { token: TOKEN }, ENTRIES);
    Object.assign(config, { connectionsKey: 'otra-clave' });

    try {
      expect(await claudeAccountToken('contoso')).toBeNull();
    } finally {
      Object.assign(config, { connectionsKey: 'clave-de-las-conexiones' });
    }
  });

  it('takes it as the terminal wraps it, with a line break in the middle', async () => {
    await setAccountToken('jefa', 'contoso', { token: `${TOKEN.slice(0, 20)}\n${TOKEN.slice(20)}\n` }, ENTRIES);

    expect(await claudeAccountToken('contoso')).toBe(TOKEN);
  });

  it("refuses what isn't a token of claude setup-token, or an unknown account, and saves nothing", async () => {
    for (const token of ['sk-ant-api03-una-api-key', '', '  \n', 42, undefined]) {
      await expect(setAccountToken('jefa', 'contoso', { token }, ENTRIES)).rejects.toThrow(/claude setup-token/);
    }
    await expect(setAccountToken('jefa', 'otra', { token: TOKEN }, ENTRIES)).rejects.toMatchObject({ status: 404 });

    expect((await view('contoso')).tokenSet).toBe(false);
    expect(await readSettingsLog()).toEqual([]);
  });
});

// #906: its quota asked again, by the smallest run, in the runner.
describe('probeAccountQuota', () => {
  it("starts the probe on the account's config and says when it was asked", async () => {
    const now = new Date('2026-12-08T03:30:00Z');

    const out = await probeAccountQuota('jefa', 'northwind', ENTRIES, now);

    expect(out).toEqual({ askedAt: now.toISOString() });
    expect(workers.launched).toEqual([['domains/workspaces/quota-probe-worker', { account: 'northwind', claudeConfigDir: '/home/x/.claude-northwind' }]]);
  });

  it('refuses an unknown account and starts nothing', async () => {
    await expect(probeAccountQuota('jefa', 'nadie', ENTRIES)).rejects.toThrow(/no es la de ningún repositorio/);

    expect(workers.launched).toEqual([]);
  });

  it('hands the page what the last probe found', async () => {
    const probe = { at: '2026-12-08T03:31:00Z', outcome: 'available' };
    usage.list = [{ account: 'northwind', claudeConfigDir: '/home/x/.claude-northwind', measuredAt: '2026-12-08T03:31:00Z', probe }];

    const { cuentas } = await accountsView(ENTRIES);

    expect(cuentas.find((c) => c.account === 'northwind')!.usage?.probe).toEqual(probe);
  });
});

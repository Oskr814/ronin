import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'ronin-cuentas-'));
const config = vi.hoisted(() => ({ settings: { dataDir: '' }, dashboard: { sessionSecret: 'secreto-de-prueba' } }));
config.settings.dataDir = dir;
vi.mock('@platform/config/config.js', () => ({
  config,
  taskEnvModel: () => undefined,
  taskEnvEffort: () => undefined,
  taskDefaultModel: () => undefined,
  taskDefaultEffort: () => undefined,
}));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const usage = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('@platform/claude/claude-usage.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/claude/claude-usage.js')>()),
  listUsage: async () => usage.list,
}));

const { readSettingsLog } = await import('./settings.js');
const { accountsView, removeAccountToken, resetApiBudget, setAccountPlan, setAccountToken } = await import('./claude-accounts.js');
const { claudeAccountToken } = await import('@platform/claude/claude-tokens.js');
const { addApiSpend } = await import('@platform/claude/api-fallback.js');

const ENTRIES = [
  { productRepo: 'northwind/shoppingcart', productRepoPath: '/sc', claudeConfigDir: '/home/x/.claude-northwind' },
  { productRepo: 'northwind/backoffice', productRepoPath: '/bo', claudeConfigDir: '/home/x/.claude-northwind' },
  { productRepo: 'Contoso/contoso', productRepoPath: '/bm', claudeConfigDir: '/home/x/.claude-contoso' },
];
const set = (account: string, body: Record<string, unknown>) => setAccountPlan('jefa', account, body, ENTRIES);
const plan = async (account: string) => (await accountsView(ENTRIES)).cuentas.find((c) => c.account === account)!.plan;
const saved = () => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));

beforeEach(() => {
  rmSync(dir, { recursive: true, force: true });
  usage.list = [];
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
    usage.list = [
      {
        account: 'northwind',
        claudeConfigDir: '/home/x/.claude-northwind',
        measuredAt: new Date().toISOString(),
        limitHitAt: new Date().toISOString(),
        limitResetAt: resetsAt,
        limitWindow: 'seven_day',
      },
    ];

    const { cuentas } = await accountsView(ENTRIES);

    expect(cuentas.find((c) => c.account === 'northwind')?.quota).toEqual({ state: 'exhausted', resetAt: resetsAt, window: 'seven_day' });
    expect(cuentas.find((c) => c.account === 'contoso')?.quota).toBeNull();
  });

  it("names a repo without claudeConfigDir after Claude Code's default account", async () => {
    expect((await accountsView([{ productRepo: 'a/b', productRepoPath: '/b' }])).cuentas).toEqual([
      expect.objectContaining({ account: 'default', claudeConfigDir: '', repos: ['a/b'] }),
    ]);
  });
});

describe('setAccountPlan', () => {
  it('saves a plan with its list price, and records the change', async () => {
    await set('contoso', { plan: 'pro' });
    expect(await plan('contoso')).toEqual({ plan: 'pro', name: 'Pro', priceUsd: 20, source: 'tablero' });
    expect(saved().accounts).toEqual({ contoso: { plan: 'pro' } });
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
    expect(saved().accounts.northwind).toEqual({ plan: 'max20' });
  });

  it('goes back to the default with plan null', async () => {
    await set('northwind', { plan: 'pro' });
    await set('northwind', { plan: null });
    expect(await plan('northwind')).toMatchObject({ plan: 'max5', priceUsd: 100, source: 'defecto' });
    expect(saved().accounts).toEqual({});
  });

  it("doesn't touch the other settings in the file", async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ values: { 'tick.concurrency': 4 }, tasks: { plan: { model: 'sonnet' } } }));
    await set('contoso', { plan: 'pro' });
    expect(saved()).toEqual({ values: { 'tick.concurrency': 4 }, tasks: { plan: { model: 'sonnet' } }, accounts: { contoso: { plan: 'pro' } } });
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

describe('the API fallback of a repo (#421)', () => {
  const entries = [
    {
      productRepo: 'acme/app',
      productRepoPath: '/a',
      claudeConfigDir: '/home/x/.claude-acme',
      apiFallback: { apiKeyEnv: 'ANTHROPIC_API_KEY_ACME_TEST', model: 'sonnet', maxUsd: 20 },
    },
    { productRepo: 'acme/web', productRepoPath: '/w', claudeConfigDir: '/home/x/.claude-acme' },
  ];

  it('shows under its account what it spent, and whether its key is set', async () => {
    await addApiSpend('acme/app', 3.5);
    const [acme] = (await accountsView(entries)).cuentas;
    expect(acme.apiFallbacks).toEqual([
      { repo: 'acme/app', model: 'sonnet', maxUsd: 20, spentUsd: 3.5, apiKeyEnv: 'ANTHROPIC_API_KEY_ACME_TEST', keySet: false },
    ]);
  });

  it('resets it to zero, and records who did', async () => {
    await addApiSpend('acme/app', 18);
    const { fallback } = await resetApiBudget('jefa', 'acme/app', entries);
    expect(fallback).toMatchObject({ spentUsd: 0, resetBy: 'jefa' });
    expect((await readSettingsLog()).map((e) => `${e.what}: ${e.from} → ${e.to}`)).toEqual(['Cuentas de Claude · acme/app · gastado por API: $18.00 → $0.00']);
    await expect(resetApiBudget('jefa', 'acme/web', entries)).rejects.toThrow(/no tiene respaldo por API/);
  });
});

describe("an account's token", () => {
  const TOKEN = 'sk-ant-oat01-inventado_123-abc';
  const view = async (account: string) => (await accountsView(ENTRIES)).cuentas.find((c) => c.account === account)!;

  it('keeps it sealed, and shows only that there is one', async () => {
    const { cuenta } = await setAccountToken('jefa', 'contoso', { token: `  ${TOKEN}\n` }, ENTRIES);

    expect(cuenta.tokenSet).toBe(true);
    expect(JSON.stringify(await accountsView(ENTRIES))).not.toContain(TOKEN);
    expect(readFileSync(join(dir, 'claude-tokens.json'), 'utf8')).not.toContain(TOKEN);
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
    config.dashboard.sessionSecret = 'otro-secreto';

    try {
      expect((await view('contoso')).tokenSet).toBe(false);
      expect(await claudeAccountToken('contoso')).toBeNull();
    } finally {
      config.dashboard.sessionSecret = 'secreto-de-prueba';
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

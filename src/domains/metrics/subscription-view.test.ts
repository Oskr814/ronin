import { describe, it, expect, vi } from 'vitest';

const PLAN = { plan: 'max5', name: 'Max 5×', priceUsd: 100, source: 'defecto' };
vi.mock('../settings/claude-accounts.js', () => ({ accountsView: () => ({ cuentas: [{ account: 'northwind', repos: ['northwind/shoppingcart'], plan: PLAN }, { account: 'bmedical', repos: ['Bmedical/bmedical'], plan: { ...PLAN, plan: 'pro', priceUsd: 20 } }] }) }));
const runs = [
  { account: 'northwind', repo: 'northwind/shoppingcart', taskType: 'fix-issue', startedAt: '2026-10-19T10:00:00Z', endedAt: '2026-10-19T11:00:00Z', costUsd: 3 },
  { account: 'bmedical', repo: 'Bmedical/bmedical', taskType: 'plan', startedAt: '2026-10-19T10:00:00Z', endedAt: '2026-10-19T11:00:00Z', costUsd: 1 },
];
vi.mock('../runs/data.js', () => ({ listRuns: () => runs }));
const readUsageHistory = vi.fn((_account: string) => []);
vi.mock('@platform/claude/claude-usage.js', () => ({ usageHistory: async (a: string) => readUsageHistory(a) }));
const repoDataOf = vi.fn(async (_repos: string[]) => []);
vi.mock('./index.js', () => ({ repoDataOf: (r: string[]) => repoDataOf(r) }));

const { subscriptionView } = await import('./subscription-view.js');
const NOW = Date.parse('2026-10-20T12:00:00Z');

describe('subscriptionView', () => {
  it('computes every account with its own history, runs, plan and repos', async () => {
    const out = (await subscriptionView([], null, NOW))!;
    expect(out.accounts).toEqual(['northwind', 'bmedical']);
    expect(out.cuentas.map((c) => [c.account, c.value.equivUsd, c.value.ratio])).toEqual([['northwind', 3, 0.03], ['bmedical', 1, 0.05]]);
    expect(readUsageHistory.mock.calls.map((c) => c[0])).toEqual(['northwind', 'bmedical']);
    expect(repoDataOf).toHaveBeenCalledWith(['Bmedical/bmedical']);
  });

  it('computes only the one asked for, and nothing for an account that isn\'t there', async () => {
    expect((await subscriptionView([], 'bmedical', NOW))!.cuentas.map((c) => c.account)).toEqual(['bmedical']);
    expect(await subscriptionView([], 'otra', NOW)).toBeNull();
  });
});

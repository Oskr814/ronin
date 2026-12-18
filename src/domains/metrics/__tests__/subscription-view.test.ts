import { describe, it, expect, vi } from 'vitest';

const PLAN = { plan: 'max5', name: 'Max 5×', priceUsd: 100, source: 'defecto' };
vi.mock('@domains/workspaces/claude-accounts.js', () => ({
  accountsView: () => ({
    cuentas: [
      { account: 'northwind', repos: ['northwind/shoppingcart'], plan: PLAN },
      { account: 'contoso', repos: ['Contoso/contoso'], plan: { ...PLAN, plan: 'pro', priceUsd: 20 } },
    ],
  }),
}));
const readUsageHistory = vi.fn((account: string) =>
  account === 'northwind' ? [{ at: '2026-10-20T10:00:00Z', sevenDay: { utilization: 0.4, resetsAt: '2026-10-21T00:00:00Z' } }] : [],
);
vi.mock('@platform/claude/claude-usage.js', () => ({ usageHistory: async (a: string) => readUsageHistory(a) }));

const { subscriptionView } = await import('../subscription-view.js');
const NOW = Date.parse('2026-10-20T12:00:00Z');

describe('subscriptionView', () => {
  it('computes every account with its own history, plan and repos', async () => {
    // Act
    const out = (await subscriptionView([], null, NOW))!;

    // Assert
    expect(out.accounts).toEqual(['northwind', 'contoso']);
    expect(out.cuentas.map((c) => [c.account, c.repos, c.week?.used ?? null])).toEqual([
      ['northwind', ['northwind/shoppingcart'], 0.4],
      ['contoso', ['Contoso/contoso'], null],
    ]);
    expect(readUsageHistory.mock.calls.map((c) => c[0])).toEqual(['northwind', 'contoso']);
  });

  it("computes only the one asked for, and nothing for an account that isn't there", async () => {
    // Act
    const one = await subscriptionView([], 'contoso', NOW);
    const none = await subscriptionView([], 'otra', NOW);

    // Assert
    expect(one!.cuentas.map((c) => c.account)).toEqual(['contoso']);
    expect(none).toBeNull();
  });
});

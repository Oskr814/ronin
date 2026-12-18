import { describe, it, expect, vi, beforeEach } from 'vitest';

// Three workspaces: tienda (the one shown), oficina (the session sees it
// too) and contoso (it doesn't). northwind runs repos of all three; contoso
// only its own; personal, none.
const PLAN = { plan: 'max5', name: 'Max 5×', priceUsd: 100, source: 'defecto' };
const SC = 'northwind/shoppingcart';
const BO = 'northwind/backoffice';
const CT = 'contoso/contoso';
const CT2 = 'contoso/tienda';
vi.mock('@domains/workspaces/claude-accounts.js', () => ({
  accountsView: () => ({
    cuentas: [
      { account: 'northwind', repos: [SC, BO, CT2], plan: PLAN },
      { account: 'contoso', repos: [CT], plan: { ...PLAN, plan: 'pro', priceUsd: 20 } },
      { account: 'personal', repos: [], plan: PLAN },
    ],
  }),
}));
const readUsageHistory = vi.fn((account: string) =>
  account === 'northwind' ? [{ at: '2026-10-20T10:00:00Z', sevenDay: { utilization: 0.4, resetsAt: '2026-10-21T00:00:00Z' } }] : [],
);
vi.mock('@platform/claude/claude-usage.js', () => ({ usageHistory: async (a: string) => readUsageHistory(a) }));

const { subscriptionView } = await import('../subscription-view.js');
const NOW = Date.parse('2026-10-20T12:00:00Z');
const scope = (workspace: string, repos: string[]) => ({
  workspace,
  repos,
  entries: [],
  workspaces: [
    { slug: 'tienda', repos: [SC] },
    { slug: 'oficina', repos: [BO] },
    { slug: 'contoso', repos: [CT, CT2] },
  ],
  seen: [
    { slug: 'tienda', name: 'Tienda' },
    { slug: 'oficina', name: 'Oficina' },
  ],
});

beforeEach(() => readUsageHistory.mockClear());

describe('subscriptionView', () => {
  it("computes only the accounts the workspace's repos run on, with only those repos", async () => {
    // Act
    const out = (await subscriptionView(scope('tienda', [SC]), null, NOW))!;

    // Assert
    expect(out.accounts).toEqual(['northwind']);
    expect(out.cuentas.map((c) => [c.account, c.repos, c.week?.used ?? null])).toEqual([['northwind', [SC], 0.4]]);
    expect(readUsageHistory.mock.calls.map((c) => c[0])).toEqual(['northwind']);
  });

  it('says which other workspaces use the account, naming only those the session sees', async () => {
    // Act
    const out = (await subscriptionView(scope('tienda', [SC]), null, NOW))!;

    // Assert
    expect(out.cuentas[0]!.sharedWith).toEqual({ names: ['Oficina'], others: 1 });
  });

  it("gives nothing for an account the workspace's repos don't run on, even asked by name", async () => {
    // Act
    const one = await subscriptionView(scope('tienda', [SC]), 'northwind', NOW);
    const another = await subscriptionView(scope('tienda', [SC]), 'contoso', NOW);
    const unused = await subscriptionView(scope('tienda', [SC]), 'personal', NOW);

    // Assert
    expect(one!.cuentas.map((c) => c.account)).toEqual(['northwind']);
    expect(another).toBeNull();
    expect(unused).toBeNull();
  });

  it('shares nothing when only the workspace uses the account', async () => {
    // Act
    const out = (await subscriptionView({ ...scope('contoso', [CT]), workspaces: [{ slug: 'contoso', repos: [CT] }] }, null, NOW))!;

    // Assert
    expect(out.cuentas.map((c) => [c.account, c.sharedWith])).toEqual([['contoso', { names: [], others: 0 }]]);
  });
});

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
const runs = [
  {
    account: 'northwind',
    repo: 'northwind/shoppingcart',
    taskType: 'fix-issue',
    startedAt: '2026-10-19T10:00:00Z',
    endedAt: '2026-10-19T11:00:00Z',
    costUsd: 3,
  },
  { account: 'contoso', repo: 'Contoso/contoso', taskType: 'plan', startedAt: '2026-10-19T10:00:00Z', endedAt: '2026-10-19T11:00:00Z', costUsd: 1 },
];
vi.mock('@platform/agents/runs.js', () => ({ listRuns: () => runs }));
const readUsageHistory = vi.fn((_account: string) => []);
vi.mock('@platform/claude/claude-usage.js', () => ({ usageHistory: async (a: string) => readUsageHistory(a) }));
const teamDataOf = vi.fn(async (_repos: string[]) => ({ issues: [], prs: [], releases: [] }));
vi.mock('../view.js', () => ({ teamDataOf: (r: string[]) => teamDataOf(r) }));

const { subscriptionView } = await import('../subscription-view.js');
const NOW = Date.parse('2026-10-20T12:00:00Z');

describe('subscriptionView', () => {
  it('computes every account with its own history, runs, plan and repos', async () => {
    const out = (await subscriptionView([], null, NOW))!;
    expect(out.accounts).toEqual(['northwind', 'contoso']);
    expect(out.cuentas.map((c) => [c.account, c.value.equivUsd, c.value.ratio])).toEqual([
      ['northwind', 3, 0.03],
      ['contoso', 1, 0.05],
    ]);
    expect(readUsageHistory.mock.calls.map((c) => c[0])).toEqual(['northwind', 'contoso']);
    expect(teamDataOf).toHaveBeenCalledWith(['Contoso/contoso']);
  });

  it("computes only the one asked for, and nothing for an account that isn't there", async () => {
    expect((await subscriptionView([], 'contoso', NOW))!.cuentas.map((c) => c.account)).toEqual(['contoso']);
    expect(await subscriptionView([], 'otra', NOW)).toBeNull();
  });
});

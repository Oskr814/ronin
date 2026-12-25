import { beforeEach, describe, it, expect, vi } from 'vitest';
import type { Access } from '@domains/access/types.js';

// Two workspaces with a repo each, each repo on its own Claude account, and
// the shoppingcart account also on a repo of a third workspace. The admin
// below sees only tienda's repo: the dashboard is in tienda.
const SC = 'northwind/shoppingcart';
const CT = 'contoso/contoso';
const BO = 'northwind/backoffice';
vi.mock('@platform/config/repos.js', () => ({
  loadRepos: async () => [
    { productRepo: SC, productRepoPath: '/x', claudeConfigDir: '/home/x/.claude-northwind' },
    { productRepo: CT, productRepoPath: '/y', claudeConfigDir: '/home/x/.claude-contoso' },
    { productRepo: BO, productRepoPath: '/z', claudeConfigDir: '/home/x/.claude-northwind' },
  ],
}));
vi.mock('@domains/metrics/sync.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/metrics/sync.js')>()),
  metricsWorkspaces: async () => [
    { id: '1', slug: 'tienda', name: 'Tienda', repos: [SC], issuesConnection: null, codeConnection: null },
    { id: '2', slug: 'contoso', name: 'Contoso', repos: [CT], issuesConnection: null, codeConnection: null },
    { id: '3', slug: 'oficina', name: 'Oficina', repos: [BO], issuesConnection: null, codeConnection: null },
  ],
}));
// Each account with the repos that run on it, as Ajustes → Workspaces says.
vi.mock('@domains/workspaces/claude-accounts.js', () => ({
  accountsView: async (entries: Array<{ productRepo: string; claudeConfigDir: string }>) => {
    const byAccount = new Map<string, string[]>();
    for (const e of entries) {
      const account = e.claudeConfigDir.split('.claude-')[1]!;
      byAccount.set(account, [...(byAccount.get(account) ?? []), e.productRepo]);
    }

    return { cuentas: [...byAccount].map(([account, repos]) => ({ account, repos, plan: { id: 'max5', name: 'Max 5×', priceUsd: 100 } })) };
  },
}));
vi.mock('@platform/claude/claude-usage.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/claude/claude-usage.js')>()),
  usageHistory: async () => [],
}));
const requestMetricsView = vi.fn(async (repos: string[], days: number, repo: string | null) => ({ repos, days, repo }));
vi.mock('@domains/metrics/view.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/metrics/view.js')>()),
  requestMetricsView: (...args: [string[], number, string | null]) => requestMetricsView(...args),
}));

const { dashboardApp } = await import('@apps/api/routes.js');
const { config } = await import('@platform/config/config.js');

beforeEach(() => {
  Object.assign(config, { metricsEnabled: true });
});

const ADMIN: Access = { admin: true, repos: [{ repo: SC, role: 'admin' }] };
const MEMBER: Access = { admin: false, repos: [{ repo: SC, role: 'todo' }] };
// The person's workspaces: tienda and oficina, not contoso.
const SCOPE = {
  current: 'tienda',
  list: [
    { slug: 'tienda', name: 'Tienda', repos: [SC], aliases: [] },
    { slug: 'oficina', name: 'Oficina', repos: [BO], aliases: [] },
  ],
};
const call = async (path: string, access: Access = ADMIN) => {
  const res = await dashboardApp.request(
    path,
    {},
    { session: { login: 'oskr814', token: 't' }, access, scope: SCOPE, incoming: {} as never, outgoing: {} as never },
  );

  return { status: res.status, body: await res.json() };
};

describe('Métricas, experimental', () => {
  it("isn't there until it's turned on", async () => {
    // Arrange
    Object.assign(config, { metricsEnabled: false });

    // Act
    const { status } = await call('/api/metrics/subscription?workspace=tienda');

    // Assert
    expect(status).toBe(404);
  });
});

describe('the subscription in Métricas, in Hono', () => {
  it('is for admins only', async () => {
    // Act
    const { status } = await call('/api/metrics/subscription?workspace=tienda', MEMBER);

    // Assert
    expect(status).toBe(403);
  });

  it("gives only the accounts of the workspace's repos, with only those, and who else uses each", async () => {
    // Act
    const { status, body } = await call('/api/metrics/subscription?workspace=tienda');

    // Assert
    expect(status).toBe(200);
    expect(body.accounts).toEqual(['northwind']);
    expect(body.cuentas.map((c: { account: string; repos: string[] }) => [c.account, c.repos])).toEqual([['northwind', [SC]]]);
    expect(body.cuentas[0].sharedWith).toEqual({ names: ['Oficina'], others: 0 });
  });

  it("doesn't see the account of a repo it doesn't see, asked by name either", async () => {
    // Act
    const missing = await call('/api/metrics/subscription?workspace=tienda&account=contoso');

    // Assert
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('no hay una cuenta de Claude contoso');
  });

  it("doesn't see a workspace it doesn't see, and asks for one", async () => {
    // Act
    const other = await call('/api/metrics/subscription?workspace=contoso');
    const none = await call('/api/metrics/subscription');

    // Assert
    expect(other.status).toBe(404);
    expect(other.body.error).toBe('no hay un workspace contoso');
    expect(none.status).toBe(400);
    expect(none.body.error).toBe('falta el workspace');
  });
});

describe('Pedidos in Métricas, in Hono', () => {
  it("reads only the repos of the workspace, and none of another's", async () => {
    // Arrange
    const both: Access = { admin: true, repos: [SC, CT].map((repo) => ({ repo, role: 'admin' as const })) };

    // Act
    const tienda = await call('/api/metrics/requests?workspace=tienda', both);
    const elsewhere = await call(`/api/metrics/requests?workspace=tienda&repo=${CT}`, both);
    const unseen = await call('/api/metrics/requests?workspace=oficina', both);

    // Assert
    expect(tienda.body).toEqual({ repos: [SC], days: 30, repo: null });
    expect(elsewhere.status).toBe(404);
    expect(unseen.status).toBe(404);
  });
});

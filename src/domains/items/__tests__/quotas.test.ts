import { describe, expect, it } from 'vitest';
import type { Quota } from '@platform/quotas/quotas.js';
import { visibleQuotas } from '../service.js';

// #508: the status bar shows only the quotas of what the session sees.
describe('visibleQuotas', () => {
  const quota = (resource: string, kind: Quota['kind'], name: string): Quota => ({
    resource,
    kind,
    name,
    state: 'exhausted',
    resetAt: '2026-11-01T00:00:00.000Z',
    source: 'test',
  });

  it("keeps the accounts and the Actions of the repos it sees, and ronin's GitHub API", () => {
    const quotas = [
      quota('claude:northwind', 'claude', 'northwind'),
      quota('claude:contoso', 'claude', 'contoso'),
      quota('github-api:ronin', 'github-api', 'ronin'),
      quota('actions:northwind/shoppingcart', 'actions', 'northwind/shoppingcart'),
      quota('actions:contoso/contoso', 'actions', 'contoso/contoso'),
    ];

    const visible = visibleQuotas(quotas, [{ productRepo: 'Northwind/Shoppingcart', productRepoPath: '/x', claudeConfigDir: '/home/x/.claude-northwind' }]);

    expect(visible.map((q) => q.resource)).toEqual(['claude:northwind', 'github-api:ronin', 'actions:northwind/shoppingcart']);
  });
});

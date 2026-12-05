import { describe, expect, it, vi } from 'vitest';
import { parseZones } from '@platform/agents/zones.js';

vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'contoso/contoso', productRepoPath: '/repo', worktreeBaseRef: 'origin/develop' }),
}));
const readZones = vi.fn(async () => parseZones('## Zonas\n### De cuidado\n- `apps/api/Erp/**`: el ERP\n'));
vi.mock('@platform/agents/zones.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readZones: (...args: unknown[]) => readZones(...(args as [])),
}));
vi.mock('@domains/runtime/manifest.js', () => ({ repoAppPaths: async () => ({ webapp: 'apps/web', backoffice: 'apps/admin' }) }));

const { estimateWork } = await import('../propose.js');

describe('the technical proposal of a work (#839)', () => {
  it('gives it the scope of its rules over the zones of the base branch, and the app most of its files fall in', async () => {
    const proposal = {
      files: ['apps/web/src/Orders.tsx', 'apps/web/src/total.ts', 'apps/api/Erp/Orders.cs'],
      creates: { screen: false, route: false, endpoint: false },
      schema: false,
      dependencies: [],
      integrations: [],
      approach: 'Sumar el IVA en el total',
      ruleDefined: true,
      found: true,
    };

    const technical = await estimateWork(proposal, new Date('2026-12-05T10:00:00Z'));

    expect(readZones).toHaveBeenCalledWith('/repo', 'origin/develop');
    expect(technical).toEqual({
      proposal,
      estimate: { scope: 'A3', reasons: ['zona de cuidado: apps/api/Erp/** (el ERP)'] },
      app: 'webapp',
      at: '2026-12-05T10:00:00.000Z',
    });
  });
});

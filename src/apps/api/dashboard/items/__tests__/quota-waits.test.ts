import { describe, expect, it, vi } from 'vitest';
import type { Quota } from '@platform/quotas/quotas.js';
import type { IssueView } from '../types.js';

vi.mock('@platform/agents/program/programs.js', () => ({ missingProgram: () => null }));

const { quotaWaitsOf, workAgentOf } = await import('../service/quota-waits.js');

// Which agents wait for their quota, and which ones a work can go on with.
const RESET = '2026-12-23T23:02:00.000Z';
const ENTRY = { productRepo: 'northwind/shoppingcart', productRepoPath: '/x', claudeConfigDir: '/home/x/.claude-northwind' };
const CLAUDE = { id: '1', integration: 'claude', name: 'Claude', default: true, resource: 'claude:northwind' };
const CODEX = { id: '2', integration: 'codex', name: 'Codex', default: false, resource: 'codex:equipo' };
const out = (resource: string): Quota => ({
  resource,
  kind: resource.split(':')[0]!,
  name: resource.split(':')[1]!,
  state: 'exhausted',
  resetAt: RESET,
  source: 'test',
});

describe('quotaWaitsOf', () => {
  it("offers the workspace's other agent when the repo's is out", () => {
    const waits = quotaWaitsOf(ENTRY, [CLAUDE, CODEX], [out('claude:northwind')]);

    expect(waits).toEqual([{ repo: ENTRY.productRepo, resetAt: RESET, others: [{ id: '2', name: 'Codex' }] }]);
  });

  it('says apart the wait of an agent only some works chose', () => {
    const waits = quotaWaitsOf(ENTRY, [CLAUDE, CODEX], [out('codex:equipo')]);

    expect(waits).toEqual([{ repo: ENTRY.productRepo, agent: '2', resetAt: RESET, others: [{ id: '1', name: 'Claude' }] }]);
  });

  it('offers none when every agent is out', () => {
    const waits = quotaWaitsOf(ENTRY, [CLAUDE, CODEX], [out('claude:northwind'), out('codex:equipo')]);

    expect(waits.map((w) => w.others)).toEqual([[], []]);
  });
});

describe('workAgentOf', () => {
  const work = (over: Partial<IssueView>) => ({ workId: '7', slices: [], ...over }) as unknown as IssueView;

  it("says the agent chosen for a delegated work, when it isn't the workspace's", () => {
    const agents = [CLAUDE, CODEX];

    const found = [work({ agent: '2' }), work({ agent: '1' }), work({ agent: '9' }), work({}), work({ undelegated: true }), undefined].map((w) =>
      workAgentOf(w, agents),
    );

    expect(found).toEqual([{ agent: '2' }, {}, {}, {}, null, null]);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpecSession } from '@domains/spec/store.js';

// The tick's start of a spec approved in ronin (#1141), with the model, the
// tracker and the plan's run standing in.

const h = vi.hoisted(() => ({
  waiting: [] as unknown[],
  files: [{ path: 'spec.md', content: '# Descuentos por volumen\n' }] as Array<{ path: string; content: string }>,
  body: 'Lo que pidió la persona.',
  quota: null as unknown,
  done: [] as string[],
  states: [] as Array<[string, string]>,
  plans: [] as unknown[][],
  blockers: [] as unknown[],
  setBody: vi.fn(),
}));

vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/notify/notifier.js', () => ({ notifyBlocker: async (b: unknown) => void h.blockers.push(b) }));
vi.mock('@platform/quotas/gate.js', () => ({ quotaWait: async () => h.quota, isQuotaWait: () => false, logQuotaWait: vi.fn() }));
vi.mock('@domains/spec/approve.js', () => ({
  approvedWaiting: async () => h.waiting,
  approvedFiles: async () => h.files,
  setPlanState: async (_db: unknown, id: string, state: string) => void h.states.push([id, state]),
}));
vi.mock('@domains/spec/milestones.js', () => ({
  conversationUrl: () => 'https://ronin.example.test/northwind/shoppingcart/issues/12',
  workTargetOf: async () => null,
}));
vi.mock('@domains/model/repo-issues.js', () => ({ readRepoIssue: async () => ({ body: h.body }), setRepoIssueBody: h.setBody }));
vi.mock('@domains/model/tracker-work.js', () => ({ adoptRepoIssue: async () => void h.done.push('adopt') }));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () => ({
    awaitPlan: async () => void h.done.push('awaitPlan'),
    unblock: async () => void h.done.push('unblock'),
    addSpecLinks: async () => void h.done.push('links'),
  }),
}));
vi.mock('../work.js', () => ({
  setState: async (_t: unknown, s: string) => void h.done.push(`state ${s}`),
  claim: async () => void h.done.push('claim'),
  issueUrl: (n: number) => `https://github.com/northwind/shoppingcart/issues/${n}`,
}));
vi.mock('./specs.js', () => ({
  runPlan: async (...args: unknown[]) => {
    h.plans.push(args);
    if (h.done.includes('fail-plan')) throw new Error('el plan no corrió');
  },
}));
vi.mock('@domains/develop/slices/prompts.js', () => ({
  githubTaskIssue: (n: number) => ({ number: n, target: n, branch: n, key: `northwind/shoppingcart#${n}` }),
}));

const { startApprovedSpecs } = await import('./approved-specs.js');

const session = (over: Partial<SpecSession> = {}) =>
  ({ id: 's1', issue: '12', issueNumber: 12, issueKey: 'northwind/shoppingcart#12', approvedBy: 'ana-dev', ...over }) as SpecSession;

describe('the start of a spec approved in ronin (#1141)', () => {
  beforeEach(() => {
    h.waiting = [];
    h.quota = null;
    h.done = [];
    h.states = [];
    h.plans = [];
    h.blockers = [];
    h.setBody.mockClear();
  });

  it('goes on its issue, with a link to the spec, and plans it with the files of the specs git', async () => {
    // Arrange
    h.waiting = [session()];

    // Act
    const started = await startApprovedSpecs();

    // Assert
    expect(h.setBody).toHaveBeenCalledWith(
      12,
      'Lo que pidió la persona.\n\n## Spec\n\n- [El spec, aprobado en ronin](https://ronin.example.test/northwind/shoppingcart/issues/12)\n',
    );
    expect(h.done).toEqual(['adopt', 'awaitPlan', 'state in-progress', 'claim', 'unblock']);
    expect(h.states).toEqual([['s1', 'started']]);
    expect(h.plans).toEqual([[expect.objectContaining({ number: 12 }), [], h.files]]);
    expect(started).toEqual([expect.objectContaining({ number: 12, title: '[spec] Descuentos por volumen' })]);
  });

  it('waits, as it is, without quota', async () => {
    // Arrange
    h.waiting = [session()];
    h.quota = { resetAt: '2026-12-21T05:00:00Z' };

    // Act
    const started = await startApprovedSpecs();

    // Assert
    expect(started).toEqual([]);
    expect(h.plans).toEqual([]);
    expect(h.states).toEqual([]);
  });

  it('blocks, and says why, one whose work could not start', async () => {
    // Arrange
    h.waiting = [session({ issueNumber: null, issueKey: 'ENG-12' })];

    // Act
    await startApprovedSpecs();

    // Assert
    expect(h.states).toEqual([['s1', 'blocked']]);
    expect(h.blockers).toEqual([expect.objectContaining({ reason: expect.stringContaining('ENG-12 no está en el modelo') })]);
  });
});

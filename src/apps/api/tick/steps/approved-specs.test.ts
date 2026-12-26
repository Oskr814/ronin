import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrackingIssue } from '@domains/model/types.js';
import type { SpecSession } from '@domains/spec/store.js';

// The tick's start of a spec approved in ronin (#1141), with the model, the
// tracker and the plan's run standing in.

const h = vi.hoisted(() => ({
  waiting: [] as unknown[],
  files: [
    { path: 'design.md', content: '# Cómo\n' },
    {
      path: 'spec.md',
      content: '# Descuentos por volumen\n\nIssue: #12.\n\n## Lo que se busca\n\nUn descuento por cliente.\n\n## Criterios\n\nR1. Por cliente.\n',
    },
  ] as Array<{ path: string; content: string }>,
  target: null as unknown,
  links: [] as unknown[][],
  body: 'Lo que pidió la persona.',
  quota: null as unknown,
  done: [] as string[],
  states: [] as Array<[string, string]>,
  plans: [] as unknown[][],
  blockers: [] as unknown[],
  setBody: vi.fn(),
  slices: [] as unknown[],
}));

vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }), currentRepo: () => null }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/notify/notifier.js', () => ({ notifyBlocker: async (b: unknown) => void h.blockers.push(b) }));
vi.mock('@platform/quotas/gate.js', () => ({ quotaWait: async () => h.quota, isQuotaWait: () => false, logQuotaWait: vi.fn() }));
vi.mock('@domains/spec/approve.js', () => ({
  approvedWaiting: async () => h.waiting,
  approvedFiles: async () => h.files,
  approvedSpecText: async () => [{ path: 'spec.md', content: 'R1. Por cliente.' }],
  setPlanState: async (_db: unknown, id: string, state: string) => void h.states.push([id, state]),
}));
vi.mock('@domains/spec/milestones.js', () => ({
  conversationUrl: () => 'https://ronin.example.test/northwind/shoppingcart/issues/12',
  workTargetOf: async () => h.target,
}));
vi.mock('@domains/model/repo-issues.js', () => ({ readRepoIssue: async () => ({ body: h.body }), setRepoIssueBody: h.setBody }));
vi.mock('@domains/model/tracker-work.js', () => ({ adoptRepoIssue: async () => void h.done.push('adopt') }));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () => ({
    slices: async () => h.slices,
    awaitPlan: async () => void h.done.push('awaitPlan'),
    unblock: async () => void h.done.push('unblock'),
    addSpecLinks: async (...args: unknown[]) => void h.links.push(args),
  }),
}));
vi.mock('../work.js', () => ({
  setState: async (_t: unknown, s: string) => void h.done.push(`state ${s}`),
  claim: async () => void h.done.push('claim'),
  taskIssueOf: () => ({ branch: 12 }),
  targetOf: () => 12,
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

const { askedOfPart, startApprovedSpecs } = await import('./approved-specs.js');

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
    h.target = null;
    h.links = [];
    h.setBody.mockClear();
  });

  it("goes on its GitHub issue, the parts' parent, with the spec at the end of its text, and plans it with the files of the specs git", async () => {
    // Arrange
    h.waiting = [session()];

    // Act
    const started = await startApprovedSpecs();

    // Assert
    expect(h.setBody).toHaveBeenCalledWith(
      12,
      'Lo que pidió la persona.\n\n## Spec\n\n[El spec aprobado](https://ronin.example.test/northwind/shoppingcart/issues/12)\n\nIssue: #12.\n\n## Lo que se busca\n\nUn descuento por cliente.\n\n## Criterios\n\nR1. Por cliente.\n',
    );
    expect(h.done).toEqual(['adopt', 'awaitPlan', 'state in-progress', 'claim', 'unblock']);
    expect(h.states).toEqual([['s1', 'started']]);
    expect(h.plans).toEqual([[expect.objectContaining({ number: 12 }), [], h.files]]);
    expect(started).toEqual([expect.objectContaining({ number: 12, title: '[spec] Descuentos por volumen' })]);
  });

  it('leaves the spec to another tracker to group its work by, once by the session, with a link in the issue', async () => {
    // Arrange
    h.waiting = [session({ issueNumber: null, issueKey: 'ENG-12', issue: 'eng-12', workId: 'w9' })];
    h.target = 'w9';

    // Act
    await startApprovedSpecs();

    // Assert
    expect(h.setBody).not.toHaveBeenCalled();
    expect(h.links).toEqual([
      [
        'w9',
        '- [El spec aprobado](https://ronin.example.test/northwind/shoppingcart/issues/12)',
        {
          spec: {
            title: 'Descuentos por volumen',
            summary: 'Un descuento por cliente.',
            link: 'https://ronin.example.test/northwind/shoppingcart/issues/12',
            files: h.files,
          },
          key: 'spec:s1',
        },
      ],
    ]);
    expect(h.plans).toEqual([[expect.objectContaining({ number: null, key: 'ENG-12', workId: 'w9' }), [], h.files]]);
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

describe('what was asked of a part, for its review (#1355)', () => {
  const issue = { number: 12, direct: false } as TrackingIssue;
  const spec = [{ path: 'spec.md', content: 'R1. Por cliente.' }];

  beforeEach(() => {
    h.slices = [
      { index: 0, title: 'La tabla', prNumber: 40, detail: { body: 'Crea la tabla.', dependsOn: [] } },
      { index: 1, title: 'La pantalla', prNumber: null, detail: { body: 'Lista los pedidos.', dependsOn: [1] } },
      { index: 2, title: 'Solo un título', prNumber: 42 },
    ];
  });

  it('is the part as its plan left it, by its number or its pull request, with the spec', async () => {
    // Act
    const staged = await askedOfPart(issue, { position: 2 });
    const published = await askedOfPart(issue, { pr: 40 });

    // Assert
    expect(staged).toEqual({ part: { title: 'La pantalla', body: 'Lista los pedidos.' }, spec });
    expect(published).toEqual({ part: { title: 'La tabla', body: 'Crea la tabla.' }, spec });
  });

  it('is only the spec for a part without its detail, or an issue delegated directly', async () => {
    // Act
    const titled = await askedOfPart(issue, { pr: 42 });
    const direct = await askedOfPart({ ...issue, direct: true }, { position: 1 });

    // Assert
    expect(titled).toEqual({ spec });
    expect(direct).toEqual({ spec });
  });
});

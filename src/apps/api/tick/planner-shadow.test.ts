import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '@domains/planner/decide.js';
import type { StackedPr } from '@domains/slices/index.js';

const repo = vi.hoisted(() => ({ value: { productRepo: 'contoso/contoso', model: { write: true, decide: 'shadow' } } as Record<string, unknown> }));
const planner = vi.hoisted(() => ({ planWork: vi.fn(), recordDiff: vi.fn(), slicePr: vi.fn() }));

vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => repo.value }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/integrations/registry/registry.js', () => ({ connectionRegistry: () => ({ resolve: vi.fn() }) }));
vi.mock('@domains/model/double-write.js', () => ({ doubleWrite: () => ({ slicePr: planner.slicePr }) }));
vi.mock('@domains/planner/planner.js', () => ({ planWork: planner.planWork }));
vi.mock('@domains/planner/shadow.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/planner/shadow.js')>()),
  recordDiff: planner.recordDiff,
}));

const { inShadow, observe, observeOn, observeQuotaCut, shadowDecide, skipShadow } = await import('./planner-shadow.js');

const KEY = 'contoso/contoso#40';
const stack = [{ number: 40, sliceIndex: 0, headRefName: 'ronin/12/slice-1', isDraft: false, headRefOid: 'abc' }] as StackedPr[];
const noSpec = async () => false;

function plans(actions: Action[]): void {
  planner.planWork.mockResolvedValue({ workId: 'w1', numbers: new Map(), snapshot: { tasks: [], changes: [] }, actions });
}

// The planner in shadow over an issue's job: what it compares and what it
// leaves alone.
describe('the planner in shadow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    repo.value = { productRepo: 'contoso/contoso', model: { write: true, decide: 'shadow' } };
  });

  it('records nothing when the tick did what the planner decided', async () => {
    plans([{ kind: 'wait', reason: 'review', change: KEY }]);

    await inShadow(12, async () => {
      await shadowDecide(12, stack, noSpec);
      observeOn(40, (change) => ({ kind: 'wait', reason: 'review', change }));
    });

    expect(planner.slicePr).toHaveBeenCalledWith(12, 0, expect.objectContaining({ number: 40, branch: 'ronin/12/slice-1', draft: false, headSha: 'abc' }));
    expect(planner.recordDiff).not.toHaveBeenCalled();
  });

  it('records what each did when they differ', async () => {
    plans([{ kind: 'fix_checks', change: KEY, signature: 'abc' }]);

    await inShadow(12, async () => {
      await shadowDecide(12, stack, noSpec);
      observeOn(40, (change) => ({ kind: 'wait', reason: 'actions_minutes', change }));
    });

    expect(planner.recordDiff).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        workId: 'w1',
        expected: [{ kind: 'wait', reason: 'actions_minutes', change: KEY }],
        found: [{ kind: 'fix_checks', change: KEY, signature: 'abc' }],
      }),
    );
  });

  it('takes an agent run the quota cut as the wait it was', async () => {
    plans([{ kind: 'wait', reason: 'quota' }]);

    await inShadow(12, async () => {
      await shadowDecide(12, [], noSpec);
      observe({ kind: 'start_task', position: 1 });
      observeQuotaCut();
    });

    expect(planner.recordDiff).not.toHaveBeenCalled();
  });

  it('does not compare a pass the tick spent on mentions', async () => {
    plans([{ kind: 'wait', reason: 'review', change: KEY }]);

    await inShadow(12, async () => {
      await shadowDecide(12, stack, noSpec);
      skipShadow('menciones en el PR #40');
      observeOn(40, (change) => ({ kind: 'fix_review', change }));
    });

    expect(planner.recordDiff).not.toHaveBeenCalled();
  });

  it('compares a pass with requests from the tablero up to the answers (§8 step 4)', async () => {
    repo.value = { productRepo: 'contoso/contoso', model: { write: true, decide: 'shadow', commentOrders: false } };
    plans([{ kind: 'answer', change: KEY }]);

    await inShadow(12, async () => {
      await shadowDecide(12, stack, noSpec);
      observeOn(40, (change) => ({ kind: 'answer', change }));
      observeOn(40, (change) => ({ kind: 'wait', reason: 'review', change }));
    });

    expect(planner.planWork).toHaveBeenCalledWith(expect.objectContaining({ requests: expect.any(Function) }), 12);
    expect(planner.recordDiff).not.toHaveBeenCalled();
  });

  it('records it when the tick answered on another PR than the planner', async () => {
    repo.value = { productRepo: 'contoso/contoso', model: { write: true, decide: 'shadow', commentOrders: false } };
    plans([{ kind: 'answer', change: KEY }]);

    await inShadow(12, async () => {
      await shadowDecide(12, stack, noSpec);
      observeOn(41, (change) => ({ kind: 'answer', change }));
    });

    expect(planner.recordDiff).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ expected: [{ kind: 'answer', change: 'contoso/contoso#41' }], found: [{ kind: 'answer', change: KEY }] }),
    );
  });

  it("never gets in the tick's way when the planner fails", async () => {
    planner.planWork.mockRejectedValue(new Error('GitHub no contesta'));
    const job = vi.fn(async () => {
      await shadowDecide(12, stack, noSpec);
      observe({ kind: 'finish' });
    });

    await inShadow(12, job);

    expect(job).toHaveBeenCalledOnce();
    expect(planner.recordDiff).not.toHaveBeenCalled();
  });

  it('stays out of a repo without the shadow on', async () => {
    repo.value = { productRepo: 'contoso/contoso', model: { write: true } };
    const job = vi.fn(async () => {
      await shadowDecide(12, stack, noSpec);
      observe({ kind: 'finish' });
    });

    await inShadow(12, job);

    expect(job).toHaveBeenCalledOnce();
    expect(planner.planWork).not.toHaveBeenCalled();
    expect(planner.slicePr).not.toHaveBeenCalled();
  });
});

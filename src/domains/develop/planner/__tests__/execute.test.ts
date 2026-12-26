import { describe, expect, it } from 'vitest';
import type { Action, ChangeView, WorkSnapshot, Effects } from '../types.js';
import { execute } from '../execute.js';

const KEY = 'contoso/contoso#40';
const ABOVE = 'contoso/contoso#41';

// Effects that write down what was asked of them, in order.
function recorder() {
  const calls: string[] = [];
  const step =
    (name: keyof Effects) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args].join(' '));
    };
  const effects: Effects = {
    startTask: step('startTask'),
    publish: step('publish'),
    plan: step('plan'),
    finish: step('finish'),
    block: step('block'),
    internalReview: step('internalReview'),
    answer: step('answer'),
    count: step('count'),
    resetChecksPending: step('resetChecksPending'),
    waitQuota: step('waitQuota'),
  };

  return { calls, effects };
}

function change(over: Partial<ChangeView> = {}): ChangeView {
  return {
    key: KEY,
    position: 1,
    base: 'main',
    draft: false,
    checks: 'pending',
    reviewDecision: null,
    attempts: 0,
    checksPendingCount: 0,
    internalReviewDue: false,
    requests: 0,
    ...over,
  };
}

function work(changes: ChangeView[] = []): WorkSnapshot {
  return { origin: 'assigned', stackPrs: false, plan: null, tasks: [], changes, rootBranch: 'main', quota: true, paused: false };
}

describe('execute', () => {
  it('counts what a wait counts, and only that', async () => {
    const { calls, effects } = recorder();
    const actions: Action[] = [
      { kind: 'wait', reason: 'checks_running', change: KEY, count: 'checks_pending' },
      { kind: 'wait', reason: 'turn', change: ABOVE },
    ];

    await execute(work([change()]), actions, effects);

    expect(calls).toEqual([`count ${KEY} checks_pending`]);
  });

  it('writes the wait for the quota, on the change or on the work', async () => {
    const { calls, effects } = recorder();
    const actions: Action[] = [{ kind: 'wait', reason: 'quota', change: KEY }];

    await execute(work([change({ checks: 'failing' })]), actions, effects);
    await execute(work(), [{ kind: 'wait', reason: 'quota' }], effects);

    expect(calls).toEqual([`waitQuota ${KEY}`, 'waitQuota ']);
  });

  it('counts what went over the limit, then blocks, and does nothing after', async () => {
    const { calls, effects } = recorder();
    const actions: Action[] = [
      { kind: 'block', reason: 'base_not_root', change: KEY, count: 'attempts' },
      { kind: 'start_task', position: 2 },
    ];

    await execute(work([change({ checks: 'failing' })]), actions, effects);

    expect(calls).toEqual([`count ${KEY} attempts`, `block base_not_root ${KEY}`]);
  });

  it('clears the counter of checks running once they concluded', async () => {
    const { calls, effects } = recorder();
    const changes = [change({ checks: 'passing', checksPendingCount: 3 }), change({ key: ABOVE, checks: 'pending', checksPendingCount: 2 })];

    await execute(work(changes), [{ kind: 'wait', reason: 'review', change: KEY }], effects);

    expect(calls).toEqual([`resetChecksPending ${KEY}`]);
  });

  it('starts, plans, finishes and runs the internal review as decided', async () => {
    const { calls, effects } = recorder();
    const actions: Action[] = [{ kind: 'internal_review', change: KEY }, { kind: 'start_task', position: 2 }, { kind: 'plan' }, { kind: 'finish' }];

    await execute(work(), actions, effects);

    expect(calls).toEqual([`internalReview ${KEY}`, 'startTask 2', 'plan', 'finish']);
  });

  it('answers what was asked from the tablero, counting nothing', async () => {
    const { calls, effects } = recorder();

    await execute(work(), [{ kind: 'answer', change: KEY }], effects);

    expect(calls).toEqual([`answer ${KEY}`]);
  });
});

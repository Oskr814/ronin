import { describe, expect, it } from 'vitest';
import type { Action, ChangeView, WorkSnapshot } from '../decide.js';
import { execute, type Effects } from '../execute.js';

const KEY = 'contoso/contoso#40';
const ABOVE = 'contoso/contoso#41';

class QuotaCut extends Error {}

// Effects that write down what was asked of them, in order; `fail` makes one throw.
function recorder(fail: Partial<Record<keyof Effects, Error>> = {}) {
  const calls: string[] = [];
  const step =
    (name: keyof Effects) =>
    async (...args: unknown[]) => {
      calls.push([name, ...args].join(' '));
      if (fail[name]) throw fail[name];
    };
  const effects: Effects = {
    startTask: step('startTask'),
    plan: step('plan'),
    finish: step('finish'),
    block: step('block'),
    internalReview: step('internalReview'),
    fixReview: step('fixReview'),
    fixChecks: step('fixChecks'),
    answer: step('answer'),
    count: step('count'),
    uncount: step('uncount'),
    recordFailure: step('recordFailure'),
    forgetFailure: step('forgetFailure'),
    resetChecksPending: step('resetChecksPending'),
    waitQuota: step('waitQuota'),
    isQuotaCut: (error) => error instanceof QuotaCut,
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
    changesOnHead: false,
    attempts: 0,
    checksPendingCount: 0,
    internalReviewDue: false,
    requests: 0,
    ...over,
  };
}

function work(changes: ChangeView[] = []): WorkSnapshot {
  return { origin: 'assigned', stackPrs: false, hasSpec: false, tasks: [], changes, rootBranch: 'main', quota: true };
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

  it('counts the attempt and the failure before fix-e2e', async () => {
    const { calls, effects } = recorder();

    await execute(work([change({ checks: 'failing' })]), [{ kind: 'fix_checks', change: KEY, signature: 'abc' }], effects);

    expect(calls).toEqual([`count ${KEY} attempts`, `recordFailure ${KEY} abc`, `fixChecks ${KEY}`]);
  });

  it('takes back the attempt and the failure when the quota cut fix-e2e, and lets the cut go on', async () => {
    const { calls, effects } = recorder({ fixChecks: new QuotaCut() });

    const run = execute(work([change({ checks: 'failing' })]), [{ kind: 'fix_checks', change: KEY, signature: 'abc' }], effects);

    await expect(run).rejects.toBeInstanceOf(QuotaCut);
    expect(calls.slice(-2)).toEqual([`uncount ${KEY}`, `forgetFailure ${KEY} abc`]);
  });

  it('keeps the attempt of a fix-review that failed for another reason', async () => {
    const { calls, effects } = recorder({ fixReview: new Error('el agente se cayó') });

    const run = execute(work([change({ checks: 'passing' })]), [{ kind: 'fix_review', change: KEY }], effects);

    await expect(run).rejects.toThrow('el agente se cayó');
    expect(calls).toEqual([`count ${KEY} attempts`, `fixReview ${KEY}`]);
  });

  it('counts what went over the limit, then blocks, and does nothing after', async () => {
    const { calls, effects } = recorder();
    const actions: Action[] = [
      { kind: 'block', reason: 'same_failure', change: KEY, count: 'attempts', signature: 'abc' },
      { kind: 'start_task', position: 2 },
    ];

    await execute(work([change({ checks: 'failing' })]), actions, effects);

    expect(calls).toEqual([`count ${KEY} attempts`, `recordFailure ${KEY} abc`, `block same_failure ${KEY}`]);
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

  it('refuses a decision that still needs to read why the checks fail', async () => {
    const { effects } = recorder();

    const run = execute(work(), [{ kind: 'read_failure', change: KEY }], effects);

    await expect(run).rejects.toThrow('le falta por qué fallan los checks');
  });
});

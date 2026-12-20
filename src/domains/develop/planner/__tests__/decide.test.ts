import { describe, expect, it } from 'vitest';
import { decide } from '../decide.js';
import type { Action, ChangeView, Limits, TaskView, WorkSnapshot } from '../types.js';

const LIMITS: Limits = { e2eRetries: 2, e2eHard: 5, checksPending: 30, retarget: 3 };
const KEY = 'contoso/contoso#40';
const ABOVE = 'contoso/contoso#41';

function task(position: number, over: Partial<TaskView> = {}): TaskView {
  return { position, state: 'pending', changeState: null, ...over };
}

function change(over: Partial<ChangeView> = {}): ChangeView {
  return {
    key: KEY,
    position: 1,
    base: 'main',
    draft: false,
    checks: 'passing',
    reviewDecision: 'review_required',
    attempts: 0,
    checksPendingCount: 0,
    internalReviewDue: false,
    requests: 0,
    ...over,
  };
}

function work(over: Partial<WorkSnapshot> = {}): WorkSnapshot {
  return { origin: 'assigned', stackPrs: false, plan: null, tasks: [], changes: [], rootBranch: 'main', quota: true, paused: false, ...over };
}

const inReview = task(1, { state: 'in_review', changeState: 'open' });

describe('decide, with no change open', () => {
  it.each<[string, Partial<WorkSnapshot>, Action]>([
    [
      'starts the first task that never had a change',
      { tasks: [task(1, { state: 'merged', changeState: 'merged' }), task(2), task(3)] },
      { kind: 'start_task', position: 2 },
    ],
    ['waits for the quota to start it', { tasks: [task(1)], quota: false }, { kind: 'wait', reason: 'quota' }],
    ["runs a spec's plan that's due", { plan: 'due' }, { kind: 'plan' }],
    ['waits for the quota to run it', { plan: 'due', quota: false }, { kind: 'wait', reason: 'quota' }],
    ['blocks a work with no tasks and nothing to plan from', {}, { kind: 'block', reason: 'empty_checklist' }],
    ['waits for the plan instead of starting a task from before it', { plan: 'running', tasks: [task(1)] }, { kind: 'wait', reason: 'plan' }],
    ['blocks when the plan ended without slices, whatever task was there', { plan: 'ended', tasks: [task(1)] }, { kind: 'block', reason: 'empty_checklist' }],
    [
      "doesn't finish with its fix merged while the plan has no slices",
      { plan: 'ended', tasks: [task(1, { state: 'merged', changeState: 'merged' })] },
      { kind: 'block', reason: 'empty_checklist' },
    ],
    [
      'blocks when a task is left whose change was closed without merging',
      { tasks: [task(1, { state: 'merged', changeState: 'merged' }), task(2, { state: 'in_review', changeState: 'closed' })] },
      { kind: 'block', reason: 'orphan_task' },
    ],
    [
      'finishes when every task is merged or discarded',
      { tasks: [task(1, { state: 'merged', changeState: 'merged' }), task(2, { state: 'discarded' })] },
      { kind: 'finish' },
    ],
  ])('%s', (_, snapshot, expected) => {
    const actions = decide(work(snapshot), LIMITS);

    expect(actions).toEqual([expected]);
  });
});

describe('decide, with a change staged for ronin to publish (#1220)', () => {
  it('publishes it before anything else, and starts no task meanwhile', () => {
    // Arrange
    const snapshot = work({ stackPrs: true, tasks: [task(1, { staged: 'review' }), task(2)] });

    // Act
    const actions = decide(snapshot, LIMITS);

    // Assert
    expect(actions).toEqual([{ kind: 'publish' }]);
  });

  it('publishes one already reviewed without quota too, and waits for quota to review one', () => {
    // Arrange
    const reviewed = work({ quota: false, tasks: [task(1, { staged: 'publish' })] });
    const unreviewed = work({ quota: false, tasks: [task(1, { staged: 'review' })] });

    // Act
    const publishing = decide(reviewed, LIMITS);
    const waiting = decide(unreviewed, LIMITS);

    // Assert
    expect(publishing).toEqual([{ kind: 'publish' }]);
    expect(waiting).toEqual([{ kind: 'wait', reason: 'quota' }]);
  });

  it('publishes nothing of a paused work', () => {
    // Arrange
    const snapshot = work({ paused: true, tasks: [task(1, { staged: 'publish' })] });

    // Act
    const actions = decide(snapshot, LIMITS);

    // Assert
    expect(actions).toEqual([{ kind: 'wait', reason: 'paused' }]);
  });
});

describe('decide, on the bottom change', () => {
  it.each<[string, Partial<ChangeView>, Partial<WorkSnapshot>, Action]>([
    ['waits while it is a draft', { draft: true, reviewDecision: 'changes_requested' }, {}, { kind: 'wait', reason: 'draft', change: KEY }],
    ['waits for the retarget, counting an attempt', { base: 'ronin/12/slice-1' }, {}, { kind: 'wait', reason: 'base', change: KEY, count: 'attempts' }],
    [
      'blocks when the retarget never comes',
      { base: 'ronin/12/slice-1', attempts: 3 },
      {},
      { kind: 'block', reason: 'base_not_root', change: KEY, count: 'attempts' },
    ],
    [
      'runs the internal review once CI is green on the head',
      { internalReviewDue: true, reviewDecision: 'approved' },
      {},
      { kind: 'internal_review', change: KEY },
    ],
    ['waits for the quota to run the internal review', { internalReviewDue: true }, { quota: false }, { kind: 'wait', reason: 'quota', change: KEY }],
    ['waits for a person to merge it, approved and green', { reviewDecision: 'approved' }, {}, { kind: 'wait', reason: 'approved', change: KEY }],
    // A review asking for changes is answered from the tablero (#836).
    [
      'waits for a request when a person asked for changes, without the internal review',
      { reviewDecision: 'changes_requested', internalReviewDue: true },
      {},
      { kind: 'wait', reason: 'changes_requested', change: KEY },
    ],
    [
      'waits for a request however many attempts it had, and never blocks for it',
      { reviewDecision: 'changes_requested', attempts: 9 },
      {},
      { kind: 'wait', reason: 'changes_requested', change: KEY },
    ],
    [
      'waits while the checks run, counting the pass',
      { checks: 'pending' },
      {},
      { kind: 'wait', reason: 'checks_running', change: KEY, count: 'checks_pending' },
    ],
    [
      'blocks when the checks never report',
      { checks: 'pending', checksPendingCount: 30 },
      {},
      { kind: 'block', reason: 'checks_never_reported', change: KEY, count: 'checks_pending' },
    ],
    ['waits for a review, green and not approved yet', {}, {}, { kind: 'wait', reason: 'review', change: KEY }],
  ])('%s', (_, over, snapshot, expected) => {
    const actions = decide(work({ tasks: [inReview], changes: [change(over)], ...snapshot }), LIMITS);

    expect(actions).toEqual([expected]);
  });
});

describe('decide, with failing checks', () => {
  const failing = (failure?: ChangeView['failure'], attempts = 0) => work({ tasks: [inReview], changes: [change({ checks: 'failing', attempts, failure })] });

  it.each<[string, WorkSnapshot, Action]>([
    ['asks for why they fail first', failing(), { kind: 'read_failure', change: KEY }],
    ['waits for the quota without reading why', { ...failing(), quota: false }, { kind: 'wait', reason: 'quota', change: KEY }],
    [
      'waits for the Actions minutes, not the code',
      failing({ outOfMinutes: true, signature: null, seen: 0 }),
      { kind: 'wait', reason: 'actions_minutes', change: KEY },
    ],
    [
      'runs fix-e2e with the failure it saw',
      failing({ outOfMinutes: false, signature: 'abc', seen: 1 }, 1),
      { kind: 'fix_checks', change: KEY, signature: 'abc' },
    ],
    [
      'blocks when the same failure comes back',
      failing({ outOfMinutes: false, signature: 'abc', seen: 2 }, 2),
      { kind: 'block', reason: 'same_failure', change: KEY, count: 'attempts', signature: 'abc' },
    ],
    [
      'blocks when every attempt fails differently past the hard limit',
      failing({ outOfMinutes: false, signature: 'xyz', seen: 0 }, 5),
      { kind: 'block', reason: 'not_converging', change: KEY, count: 'attempts', signature: 'xyz' },
    ],
    [
      'counts attempts alone when the checks cannot say why',
      failing({ outOfMinutes: false, signature: null, seen: 0 }, 1),
      { kind: 'fix_checks', change: KEY, signature: null },
    ],
    [
      'blocks on attempts alone when the checks cannot say why',
      failing({ outOfMinutes: false, signature: null, seen: 0 }, 2),
      { kind: 'block', reason: 'checks_failing', change: KEY, count: 'attempts' },
    ],
  ])('%s', (_, snapshot, expected) => {
    const actions = decide(snapshot, LIMITS);

    expect(actions).toEqual([expected]);
  });
});

describe('decide, on a stack', () => {
  const tasks = [inReview, task(2, { state: 'in_review', changeState: 'open' }), task(3)];

  it('lets the changes above the bottom wait their turn, failing CI and all', () => {
    const snapshot = work({ tasks, changes: [change(), change({ key: ABOVE, position: 2, base: 'ronin/12/slice-1', checks: 'failing' })] });

    const actions = decide(snapshot, LIMITS);

    expect(actions).toEqual([
      { kind: 'wait', reason: 'review', change: KEY },
      { kind: 'wait', reason: 'turn', change: ABOVE },
    ]);
  });

  it('waits for a request on a review asking for changes above the bottom too', () => {
    const above = change({ key: ABOVE, position: 2, base: 'ronin/12/slice-1', reviewDecision: 'changes_requested' });

    const actions = decide(work({ tasks, changes: [change(), above] }), LIMITS);

    expect(actions).toEqual([
      { kind: 'wait', reason: 'review', change: KEY },
      { kind: 'wait', reason: 'changes_requested', change: ABOVE },
    ]);
  });

  it('stops at a block, and starts nothing after it', () => {
    const snapshot = work({ tasks, stackPrs: true, changes: [change({ checks: 'pending', checksPendingCount: 30 }), change({ key: ABOVE, position: 2 })] });

    const actions = decide(snapshot, LIMITS);

    expect(actions).toEqual([{ kind: 'block', reason: 'checks_never_reported', change: KEY, count: 'checks_pending' }]);
  });

  it('answers what was asked from the tablero first, bottom up, and decides nothing else (§8 step 4)', () => {
    const snapshot = work({ tasks, changes: [change({ checks: 'failing', requests: 1 }), change({ key: ABOVE, position: 2, requests: 2 })] });

    const actions = decide(snapshot, LIMITS);

    expect(actions).toEqual([
      { kind: 'answer', change: KEY },
      { kind: 'answer', change: ABOVE },
    ]);
  });

  it("doesn't answer on a draft, as the tick", () => {
    const snapshot = work({ tasks, changes: [change(), change({ key: ABOVE, position: 2, draft: true, requests: 1 })] });

    const actions = decide(snapshot, LIMITS);

    expect(actions).toEqual([
      { kind: 'wait', reason: 'review', change: KEY },
      { kind: 'wait', reason: 'draft', change: ABOVE },
    ]);
  });

  it('leaves them in line without quota, and decides the rest as if they were not there', () => {
    const snapshot = work({ tasks, quota: false, changes: [change({ requests: 1 })] });

    const actions = decide(snapshot, LIMITS);

    expect(actions).toEqual([{ kind: 'wait', reason: 'review', change: KEY }]);
  });

  it('starts the next task while the stack is open only with stackPrs', () => {
    const sequential = decide(work({ tasks, changes: [change()] }), LIMITS);

    const stacked = decide(work({ tasks, changes: [change()], stackPrs: true }), LIMITS);

    expect(sequential).toEqual([{ kind: 'wait', reason: 'review', change: KEY }]);
    expect(stacked).toEqual([
      { kind: 'wait', reason: 'review', change: KEY },
      { kind: 'start_task', position: 3 },
    ]);
  });
});

describe('decide, on a paused work (#973)', () => {
  const merged = task(1, { state: 'merged', changeState: 'merged' });

  it.each<[string, Partial<WorkSnapshot>, Action]>([
    ["doesn't start the next task", { tasks: [merged, task(2)] }, { kind: 'wait', reason: 'paused' }],
    ["doesn't plan again", { plan: 'due' }, { kind: 'wait', reason: 'paused' }],
    ["doesn't finish while its plan has no slices", { plan: 'ended', tasks: [merged] }, { kind: 'wait', reason: 'paused' }],
    ["doesn't answer what was asked from the tablero", { tasks: [inReview], changes: [change({ requests: 1 })] }, { kind: 'wait', reason: 'paused' }],
    ["doesn't run the internal review", { tasks: [inReview], changes: [change({ internalReviewDue: true })] }, { kind: 'wait', reason: 'paused' }],
    [
      "doesn't fix the checks nor count a pass",
      { tasks: [inReview], changes: [change({ checks: 'pending', checksPendingCount: 30 })] },
      { kind: 'wait', reason: 'paused' },
    ],
    ['finishes when what was left got merged by hand', { tasks: [merged, task(2, { state: 'merged', changeState: 'merged' })] }, { kind: 'finish' }],
  ])('%s', (_, snapshot, expected) => {
    const actions = decide(work({ ...snapshot, paused: true }), LIMITS);

    expect(actions).toEqual([expected]);
  });
});

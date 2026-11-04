import { describe, expect, it } from 'vitest';
import { byPriority, issueJobPriority, PRIORITY, priorityOf } from './priority.js';

// #508: what a person waits on first, then new work, then the background.
describe('the priority of a job', () => {
  it('puts what a person waits on first, then reviews of others, new work, the background, and CI last', () => {
    const order = ['update', 'spike', 'external-review', 'fix-comments-external', 'ci', 'portal-request', 'exploration-pr', 'revise-spec'].sort(
      (a, b) => priorityOf(b) - priorityOf(a),
    );

    expect(order.slice(0, 3).sort()).toEqual(['fix-comments-external', 'portal-request', 'revise-spec']);
    expect(order.slice(3)).toEqual(['external-review', 'spike', 'update', 'exploration-pr', 'ci']);
    expect(priorityOf('ci')).toBe(-1);
    expect(priorityOf('something-new')).toBe(PRIORITY.work);
  });

  it('goes ahead with an issue whose PR waits on ronin for a person: changes requested, or green for its internal review', () => {
    const pr = (over: Partial<{ reviewDecision: string; checksPassing: boolean; checksPending: boolean }> = {}) => ({
      reviewDecision: '',
      checksPassing: false,
      checksPending: false,
      ...over,
    });

    expect(issueJobPriority([pr({ reviewDecision: 'CHANGES_REQUESTED' })])).toBe(PRIORITY.person);
    expect(issueJobPriority([pr({ checksPassing: true })])).toBe(PRIORITY.person);
    expect(issueJobPriority([pr()])).toBe(PRIORITY.work);
    expect(issueJobPriority([pr({ checksPassing: true, checksPending: true })])).toBe(PRIORITY.work);
    expect(issueJobPriority([])).toBe(PRIORITY.work);
  });
});

describe('byPriority', () => {
  it('orders the higher first and keeps the order they came in among equals', () => {
    const jobs = [
      { kind: 'issue', label: 'nueva slice A', priority: PRIORITY.work },
      { kind: 'update', label: 'v1.2.0' },
      { kind: 'issue', label: 'cambios pedidos', priority: PRIORITY.person },
      { kind: 'external-review', label: 'PR #5' },
      { kind: 'issue', label: 'nueva slice B', priority: PRIORITY.work },
      { kind: 'fix-comments-external', label: 'PR #6' },
    ];

    expect(byPriority(jobs).map((j) => j.label)).toEqual(['cambios pedidos', 'PR #6', 'PR #5', 'nueva slice A', 'nueva slice B', 'v1.2.0']);
  });
});

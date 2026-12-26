import { describe, expect, it } from 'vitest';
import { attention, type AttentionItem } from './attention.js';

const NOW = Date.parse('2026-10-21T15:00:00Z');
const passing = { isDraft: false, reviewDecision: null, checks: [{ outcome: 'passed' }] };

function item(id: string, extra: Partial<AttentionItem> = {}): AttentionItem & { id: string } {
  return { id, kind: 'issue', status: 'waiting', slices: [{}], pr: passing, ...extra };
}

describe('attention', () => {
  it('sorts each item where it waits on a person', () => {
    const items = [
      item('blocked', { status: 'blocked', pr: null }),
      item('review'),
      item('exploration', { kind: 'pr', note: 'Pull request de exploración abierto' }),
      item('working', { status: 'working' }),
    ];

    const found = attention({ items, previews: ['preview'] }, NOW);

    expect(found.blocked.map((i) => i.id)).toEqual(['blocked']);
    expect(found.review.map((i) => i.id)).toEqual(['review']);
    expect(found.exploration.map((i) => i.id)).toEqual(['exploration']);
    expect(found.previews).toEqual(['preview']);
  });

  it('leaves out a PR that is a draft, has changes asked for or a check not passing', () => {
    const items = [
      item('draft', { pr: { ...passing, isDraft: true } }),
      item('changes', { pr: { ...passing, reviewDecision: 'CHANGES_REQUESTED' } }),
      item('failing', { pr: { ...passing, checks: [{ outcome: 'failed' }] } }),
      item('no-slices', { slices: [] }),
    ];

    const found = attention({ items, previews: [] }, NOW);

    expect(found.review).toEqual([]);
  });

  it('says which PRs have failing checks, the longest waiting first, but a draft or one with an agent on it', () => {
    const failing = { ...passing, checks: [{ outcome: 'passed' }, { outcome: 'failed' }] };
    const items = [
      item('recent', { pr: failing, lastRun: { endedAt: '2026-10-21T14:00:00Z' } }),
      item('old', { pr: { ...failing, reviewDecision: 'CHANGES_REQUESTED' }, lastRun: { endedAt: '2026-10-20T09:00:00Z' } }),
      item('draft', { pr: { ...failing, isDraft: true } }),
      item('working', { pr: failing, status: 'running' }),
      item('pending', { pr: { ...passing, checks: [{ outcome: 'pending' }] } }),
      item('green'),
    ];

    const found = attention({ items, previews: [] }, NOW);

    expect(found.failing.map((i) => i.id)).toEqual(['old', 'recent']);
    expect(found.review.map((i) => i.id)).toEqual(['green']);
  });

  it('puts the longest waiting review first', () => {
    const items = [
      item('recent', { lastRun: { endedAt: '2026-10-21T14:00:00Z' } }),
      item('old', { lastRun: { endedAt: '2026-10-20T09:00:00Z' } }),
      item('never'),
    ];

    const found = attention({ items, previews: [] }, NOW);

    expect(found.review.map((i) => i.id)).toEqual(['old', 'recent', 'never']);
  });
});

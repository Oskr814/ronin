import { describe, expect, it } from 'vitest';
import { differences, renderSummary, resultsOf, type Summary } from './report.js';
import type { EvalRun } from './run.js';

const run = (name: string, result: EvalRun['result'], over: Partial<EvalRun> = {}): EvalRun => ({
  case: name,
  attempt: 1,
  result,
  checks: result === 'fail' ? [{ name: 'hace lo que pide el issue', ok: false }] : [],
  durationMs: 60_000,
  stats: { outputTokens: 100 },
  ...over,
});

const summary = (over: Partial<Summary> = {}): Summary => ({
  at: '2026-12-24T00:00:00.000Z',
  model: 'large',
  effort: 'high',
  commit: 'abc',
  dirty: false,
  skill: 's1',
  cases: 'c1',
  results: [],
  ...over,
});

describe('resultsOf', () => {
  it('leaves out of the count what could not be tried', () => {
    const [a] = resultsOf(['a'], [run('a', 'pass'), run('a', 'fail', { durationMs: 180_000 }), run('a', 'none')]);

    expect(a).toEqual({ case: 'a', passed: 1, tried: 2, medianMs: 120_000, medianOutputTokens: 100, failed: { 'hace lo que pide el issue': 1 } });
  });
});

describe('renderSummary', () => {
  const before = summary({ results: resultsOf(['a', 'b'], [run('a', 'pass'), run('b', 'pass')]) });

  it('says what failed, and how it was before', () => {
    const now = summary({ results: resultsOf(['a'], [run('a', 'fail')]) });
    const text = renderSummary(now, before);

    expect(text).toContain('a  0 de 1');
    expect(text).toContain('antes: 1 de 1');
    expect(text).toContain('✗ hace lo que pide el issue (1)');
  });

  it('compares only the cases both have', () => {
    const now = summary({ results: resultsOf(['a', 'c'], [run('a', 'pass'), run('c', 'fail')]) });

    expect(renderSummary(now, before)).toContain('En los casos que comparten: 1 de 1, antes 1 de 1');
  });
});

describe('differences', () => {
  it('names what else changed', () => {
    expect(differences(summary(), summary())).toEqual([]);
    expect(differences(summary({ model: 'medium', skill: 's2', cases: 'c2' }), summary())).toHaveLength(3);
  });
});

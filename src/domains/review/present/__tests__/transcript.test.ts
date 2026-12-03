import { describe, it, expect } from 'vitest';
import type { RunSummary } from '@platform/agents/runs.js';
import { codeRuns, MAX_TRANSCRIPT, transcriptOf } from '../transcript.js';

const run = (runId: string, taskType: string, ended = true) => ({ runId, taskType, ...(ended ? { endedAt: '2026-10-25T12:00:00Z' } : {}) }) as RunSummary;
const step = (type: string, text: string) => ({ type, text });

describe('the runs that wrote a PR', () => {
  it('takes the ones that wrote code and ended, oldest first', () => {
    const runs = [run('r4', 'fix-comments', false), run('r3', 'internal-review'), run('r2', 'fix-comments'), run('r1', 'implement-slice')];

    const ids = codeRuns(runs);

    expect(ids).toEqual(['r1', 'r2']);
  });

  it('tells each run with its header and its steps', () => {
    const read = (id: string) =>
      id === 'gone' ? null : { header: `=== ${id}`, steps: [step('text', `Decidí usar un socket en ${id}.`), step('tool', '[herramienta] $ pnpm test')] };

    const out = transcriptOf(['r1', 'gone', 'r2'], read);

    expect(out).toBe('=== r1\nDecidí usar un socket en r1.\n[herramienta] $ pnpm test\n\n=== r2\nDecidí usar un socket en r2.\n[herramienta] $ pnpm test');
  });

  it('too long, leaves the tools out first, then the oldest of what it said', () => {
    const long = 'x'.repeat(MAX_TRANSCRIPT / 2);
    const read = (id: string) => ({ header: `=== ${id}`, steps: [step('text', `${id}:${long}`), step('tool', `[herramienta] ${long}`)] });

    const twoRuns = transcriptOf(['r1'], read);
    const threeRuns = transcriptOf(['r1', 'r2', 'r3'], read);

    expect(twoRuns).not.toContain('[herramienta]');
    expect(twoRuns).toContain('r1:x');
    expect(threeRuns.startsWith('[…corridas anteriores recortadas]\n')).toBe(true);
    expect(threeRuns).toContain('r3:x');
    expect(threeRuns).not.toContain('r1:x');
  });
});

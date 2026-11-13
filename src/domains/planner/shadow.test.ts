import { describe as group, expect, it } from 'vitest';
import { describe, sameDecision } from './shadow.js';

const KEY = 'contoso/contoso#40';

group("the shadow's comparison", () => {
  it('says what was done, why and where', () => {
    const lines = [
      describe({ kind: 'wait', reason: 'checks_running', change: KEY, count: 'checks_pending' }),
      describe({ kind: 'start_task', position: 2 }),
      describe({ kind: 'block', reason: 'orphan_task' }),
    ];

    expect(lines).toEqual(['wait:checks_running contoso/contoso#40', 'start_task tarea 2', 'block:orphan_task']);
  });

  it("leaves out what a wait counts and fix-e2e's signature, the executor's business", () => {
    const same = sameDecision(
      [
        { kind: 'wait', reason: 'base', change: KEY },
        { kind: 'fix_checks', change: KEY, signature: null },
      ],
      [
        { kind: 'wait', reason: 'base', change: KEY, count: 'attempts' },
        { kind: 'fix_checks', change: KEY, signature: 'abc' },
      ],
    );

    expect(same).toBe(true);
  });

  it('tells apart a different step, a different change and a missing step', () => {
    const tick = [{ kind: 'wait', reason: 'review', change: KEY }] as const;

    const results = [
      sameDecision([...tick], [{ kind: 'wait', reason: 'approved', change: KEY }]),
      sameDecision([...tick], [{ kind: 'wait', reason: 'review', change: 'contoso/contoso#41' }]),
      sameDecision([...tick], [...tick, { kind: 'start_task', position: 2 }]),
    ];

    expect(results).toEqual([false, false, false]);
  });
});

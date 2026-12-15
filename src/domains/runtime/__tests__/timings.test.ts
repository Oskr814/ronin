import { describe, it, expect } from 'vitest';
import { stepTimingsOf, timeStep, timeSteps } from '../app/timings.js';
import type { AppStep, StepTiming } from '@domains/runtime/types.js';

// A clock that moves only when a step says so.
function fakeClock() {
  let t = 0;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

const compose: AppStep = { compose: 'up' };
const install: AppStep = { run: 'pnpm install', name: 'dependencias' };
const web: AppStep = { name: 'web', start: 'vite' };
const ready: AppStep = { wait: 'http://127.0.0.1:{{port.web}}' };

describe('timeSteps', () => {
  it('times each step it runs, in the manifest order, and tells the rest as skipped', async () => {
    const clock = fakeClock();
    const took: Record<string, number> = { compose: 165_000, web: 2_000 };
    const ran: string[] = [];

    const timings = await timeSteps(
      [compose, install, web],
      [web, compose],
      async (step) => {
        const label = 'compose' in step ? 'compose' : 'web';
        ran.push(label);
        clock.advance(took[label]);
      },
      clock.now,
    );

    expect(ran).toEqual(['compose', 'web']);
    expect(timings).toEqual([
      { step: 'compose', ms: 165_000, outcome: 'ran' },
      { step: 'dependencias', ms: 0, outcome: 'skipped' },
      { step: 'web', ms: 2_000, outcome: 'ran' },
    ]);
  });

  it('stops at the step that fails, and carries on its error how far it got', async () => {
    const clock = fakeClock();
    const failure = new Error('pnpm install falló');

    const run = timeSteps(
      [compose, install, web, ready],
      [compose, install, web, ready],
      async (step) => {
        clock.advance(1_000);
        if (step === install) throw failure;
      },
      clock.now,
    );

    await expect(run).rejects.toBe(failure);
    expect(stepTimingsOf(failure)).toEqual([
      { step: 'compose', ms: 1_000, outcome: 'ran' },
      { step: 'dependencias', ms: 1_000, outcome: 'failed' },
      { step: 'web', ms: 0, outcome: 'skipped' },
      { step: 'http://127.0.0.1:{{port.web}}', ms: 0, outcome: 'skipped' },
    ]);
  });

  it('runs a step that is not in the manifest after it', async () => {
    const extra: AppStep = { run: 'pnpm migrate' };

    const timings = await timeSteps([compose], [extra], async () => {});

    expect(timings.map((t) => [t.step, t.outcome])).toEqual([
      ['compose', 'skipped'],
      ['pnpm migrate', 'ran'],
    ]);
  });
});

describe('timeStep', () => {
  it('adds what it took to the timings, failed or not', async () => {
    const clock = fakeClock();
    const timings: StepTiming[] = [];
    const failure = new Error('no respondió');

    await timeStep('baseUrl', async () => void clock.advance(3_000), timings, clock.now);
    const failed = timeStep(
      'baseUrl',
      async () => {
        clock.advance(120_000);
        throw failure;
      },
      timings,
      clock.now,
    );

    await expect(failed).rejects.toBe(failure);
    expect(timings).toEqual([
      { step: 'baseUrl', ms: 3_000, outcome: 'ran' },
      { step: 'baseUrl', ms: 120_000, outcome: 'failed' },
    ]);
    expect(stepTimingsOf(failure)).toEqual(timings);
  });

  it('has nothing to say of an error that did not come from a step', () => {
    const outside = new Error('otra cosa');

    const timings = [stepTimingsOf(outside), stepTimingsOf('texto'), stepTimingsOf(null)];

    expect(timings).toEqual([undefined, undefined, undefined]);
  });
});

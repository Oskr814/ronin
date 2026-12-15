import type { AppStep, StepTiming } from '@domains/runtime/types.js';
import { stepLabel } from './steps.js';

// How long each step of a run of the app took (AppSession.steps): what a
// preview keeps to show where its time went. A run that fails still says
// it, on its error (stepTimingsOf).

const TIMINGS = 'stepTimings';

function withStepTimings(error: unknown, timings: StepTiming[]): unknown {
  if (typeof error === 'object' && error !== null) Object.assign(error, { [TIMINGS]: [...timings] });

  return error;
}

// The steps a run that failed got through, the failed one last; undefined
// for an error that didn't come from one.
export function stepTimingsOf(error: unknown): StepTiming[] | undefined {
  if (typeof error !== 'object' || error === null) return undefined;

  const timings = (error as Record<string, unknown>)[TIMINGS];
  return Array.isArray(timings) ? (timings as StepTiming[]) : undefined;
}

// Runs `run` and adds to `timings` how long it took, as `step`: `skipped`
// when `run` says it had nothing to do (its data came from a copy). A
// failure is added too, and carried on the error with everything before it.
export async function timeStep(step: string, run: () => Promise<void | 'skipped'>, timings: StepTiming[], now: () => number = Date.now): Promise<void> {
  const started = now();
  let done: void | 'skipped';
  try {
    done = await run();
  } catch (error) {
    timings.push({ step, ms: now() - started, outcome: 'failed' });
    throw withStepTimings(error, timings);
  }

  timings.push({ step, ms: now() - started, outcome: done === 'skipped' ? 'skipped' : 'ran' });
}

// Runs `toRun`, in the manifest's order, and times each: the rest of
// `all` are `skipped`, and so is every step after one that fails. A step
// to run that isn't in `all` goes after it.
export async function timeSteps(
  all: AppStep[],
  toRun: AppStep[],
  run: (step: AppStep) => Promise<void | 'skipped'>,
  now: () => number = Date.now,
): Promise<StepTiming[]> {
  const timings: StepTiming[] = [];
  const order = [...all, ...toRun.filter((step) => !all.includes(step))];
  let failure: { error: unknown } | null = null;
  for (const step of order) {
    if (failure || !toRun.includes(step)) {
      timings.push({ step: stepLabel(step), ms: 0, outcome: 'skipped' });
      continue;
    }

    try {
      await timeStep(stepLabel(step), () => run(step), timings, now);
    } catch (error) {
      failure = { error };
    }
  }

  if (failure) throw withStepTimings(failure.error, timings);

  return timings;
}

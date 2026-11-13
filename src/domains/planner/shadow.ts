import type { Db } from '@platform/db/db.js';
import { recordEvent } from '@domains/work/events.js';
import type { Action, WorkSnapshot } from './decide.js';

// The planner in shadow (#501, S3 step 3, `"model": { "decide": "shadow" }`):
// the tick still decides and acts, and the planner decides from the same
// moment without acting. What each did is compared, and a difference is
// written as a planner.diff event on the work, as import.diff was the
// control of the import: `expected` is what the tick did, `found` what the
// planner would have done.

// One step of what the tick did, in the planner's words.
export type Observed = Action;

// What the comparison looks at: what was done, why and on which change.
// What a wait counts and the signature fix-e2e went with are the
// executor's business.
export function describe(action: Action): string {
  const why = 'reason' in action ? `:${action.reason}` : '';
  const where = 'change' in action && action.change ? ` ${action.change}` : 'position' in action ? ` tarea ${action.position}` : '';

  return `${action.kind}${why}${where}`;
}

export function sameDecision(expected: Observed[], found: Action[]): boolean {
  return expected.length === found.length && expected.every((a, i) => describe(a) === describe(found[i]!));
}

export interface Diff {
  workId: string;
  expected: Observed[];
  found: Action[];
  snapshot: WorkSnapshot;
}

export async function recordDiff(db: Db, diff: Diff): Promise<void> {
  await recordEvent(
    db,
    { source: 'planner' },
    {
      entity: { type: 'work', id: diff.workId },
      kind: 'planner.diff',
      payload: {
        expected: diff.expected.map(describe),
        found: diff.found.map(describe),
        snapshot: diff.snapshot as unknown as Record<string, unknown>,
      },
    },
  );
}

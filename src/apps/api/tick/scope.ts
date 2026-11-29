// The flows a run goes through, and the repo-wide step of one.
import { withResourceLock } from '@platform/locks/locks.js';
import { log } from '@platform/logger.js';
import type { EventComment } from '@platform/github/run-memo.js';

// The flows a run goes through. The cron tick runs every one of them, over
// everything; an event handler (apps/api/webhooks/handler.ts) only the ones its event
// can move — see apps/api/webhooks/events.ts's scopeForEvent.
export type Flow =
  | 'assign'
  | 'sweeps'
  | 'auto-merge'
  // The request portal's issues (#114): an approved one's PR gets
  // ronin:auto-merge, its merge tells the person; so does the team's issue
  // closing.
  | 'portal'
  // The releases ronin published (#158): their workflow ending tells the
  // portal requests they carried.
  | 'deploys'
  // A repo out of Actions minutes: its CI goes to ronin's runner (#474).
  | 'ci-quota'
  // A running /preview moving to its PR's new commit. Only an event's
  // handler launches it, before it waits for anything (see
  // apps/api/webhooks/handler.ts); the cron pass does it in the sweeps.
  | 'previews'
  | 'issues'
  | 'idle-commands'
  | 'pr-commands'
  | 'review'
  | 'issue-commands'
  | 'updates'
  | 'exploration'
  | 'nightly';

// What an event handler's run covers: its flows, and of their jobs only the
// ones touching one of `resources` (issue-N, pr-N, updates — see locks.ts).
export interface Scope {
  flows: Flow[];
  resources: string[];
  // The comments the events brought (#370): the run looks for mentions on
  // their issue or PR in them, without reading its comments again.
  comments?: EventComment[];
}

// A repo-wide step (assignments, sweeps, auto-merge), under a lock of its
// own so two processes never run it at once: the tick skips it when it's
// taken, a handler waits for it. Never holds anything else while it waits —
// whoever has a step's lock is running it, not waiting — so it can't
// deadlock with the resources a handler pinned.
// `steps` gets how long each step took (#235, stage 1), for tick_complete.
export async function repoStep(scope: Scope | undefined, flow: Flow, fn: () => Promise<void>, steps?: Record<string, number>): Promise<void> {
  if (scope && !scope.flows.includes(flow)) return;
  const start = performance.now();
  const ran = await withResourceLock(flow, scope ? 'wait' : 'skip', fn);
  if (!ran) log.info(`${flow}: ya lo está haciendo otro proceso, se salta`);
  else if (steps) steps[flow] = Math.round(performance.now() - start);
}

export function numbersOf(resources: string[], prefix: 'pr' | 'issue'): number[] {
  // An issue of another tracker (issue-eng-12) isn't a number of the repo's.
  return resources.flatMap((r) => (r.startsWith(`${prefix}-`) && /^\d+$/.test(r.slice(prefix.length + 1)) ? [Number(r.slice(prefix.length + 1))] : []));
}

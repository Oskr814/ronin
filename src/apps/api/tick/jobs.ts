// A run's jobs: what each one holds while it runs, and the caps per kind.
import type { Job } from '@platform/workers/concurrency.js';
import { priorityOf } from '@platform/workers/priority.js';
import { issueResource, prResource, withResourceLock, withSlots } from '@platform/locks/locks.js';
import type { BranchId } from '@domains/slices/types.js';
import { concurrencyFor, config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';

// Per-kind limits inside a tick's single job pool (concurrencyFor()
// overall): external reviews are the heaviest run on the account's quota —
// three at once once exhausted its session limit.
export const JOB_CAPS: Record<string, number> = {
  get 'external-review'() {
    return config.externalReviewConcurrency;
  },
  // Both write the same week's exploration checkout.
  'exploration-pr': 1,
  'explore-launch': 1,
};

// A unit of a run's work and what it touches. `lock` is held while it runs
// (locks.ts): the cron tick and an event handler never work on the same
// issue or PR at once — whoever comes second skips it (the tick) or already
// waited for it (a handler, see runScoped). `resources` is what an event's
// Scope is matched against.
export interface TickJob extends Job {
  lock: string;
  resources: string[];
}

export function prJob(kind: string, prNumber: number, run: () => Promise<void>): TickJob {
  return { kind, label: `pull request #${prNumber}`, lock: prResource(prNumber), resources: [prResource(prNumber)], run };
}

export function issueJob(kind: string, issue: BranchId, run: () => Promise<void>, label = `issue #${issue}`): TickJob {
  return { kind, label, lock: issueResource(issue), resources: [issueResource(issue)], run };
}

// Jobs that never run an agent — they answer, launch a worker or apply a
// label — so they don't take a slot of the quota, and never wait behind
// three long `claude -p` runs to answer a /help.
const NO_SLOT_KINDS = new Set(['pr-commands', 'idle-commands', 'explore-launch', 'prototype-launch']);

// The job as it runs: holding its lock, then a slot of the runner-wide
// quota (shared with every other process, see locks.ts's withSlots) — the
// same limits runJobs keeps inside this one.
export function guarded(job: TickJob): Job {
  return {
    kind: job.kind,
    label: job.label,
    ...(job.priority !== undefined ? { priority: job.priority } : {}),
    run: async () => {
      const work = NO_SLOT_KINDS.has(job.kind)
        ? job.run
        : () => withSlots(job.kind, concurrencyFor(), JOB_CAPS, job.run, job.label, job.priority ?? priorityOf(job.kind));
      const ran = await withResourceLock(job.lock, 'skip', work);
      if (!ran) log.info(`${job.kind} ${job.label}: ya lo está atendiendo otro proceso, se salta`);
    },
  };
}

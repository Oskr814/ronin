import type { BlockCause } from '../notify/notifier.js';

// Per-machine cache, never the source of truth for anything GitHub or the
// model already track, so a missing/corrupt file is always safe to treat as
// empty. claimedIssues is left from the claim by label, which the model
// keeps since #501's B2c (works.runner_id). Never committed (see .gitignore). With
// DATABASE_URL (#235, stage 3.3), it's rows of repo_state instead
// (local-state-db.ts), one per entry.
export interface LocalState {
  claimedIssues: number[];
  // PR number -> consecutive-tick count of "checks still pending" — kept
  // here instead of as a GitHub label because its limit (tens of ticks) would
  // otherwise mean a label swap every tick, flooding the issue's activity
  // timeline. Losing this on a process restart just means the wait starts
  // over with full patience, never less — harmless either way.
  checksPendingCounts: Record<string, number>;
  // PR number -> last head SHA an external-review run actually completed
  // for — see docs/superpowers/specs/2026-08-20-external-pr-review-design.md.
  // A PR with no entry (or a stale one) is due for a fresh review next tick.
  lastReviewedSha: Record<string, string>;
  // PR number -> last head SHA of one of ronin's own PRs the internal review
  // (#194, domains/review/internal.ts) is done with, its fixes included:
  // auto-merge waits until it's the head's.
  internalReviewedSha: Record<string, string>;
  // PR number -> head SHA whose internal review failed: not retried every
  // tick on the same commit (a new one does get its review), and auto-merge
  // keeps waiting, so a person merges it.
  internalReviewFailed: Record<string, string>;
  // Set once the PRs that were already open when the internal review
  // arrived got recorded as reviewed on their head, so only new work goes
  // through it (seedInternalReviews). Undefined means "never seeded".
  internalReviewSeeded?: boolean;
  // PR number -> failure signature (failure-signature.ts) -> how many times
  // its checks were seen failing that way. Never reset on a green run, like
  // fabro's circuit breaker: "fix, pass, break the same way again" is still
  // not converging. Losing it only means more patience, never less — the
  // attempts label keeps the hard limit (docs/BLOCKING.md).
  failureSignatures: Record<string, Record<string, number>>;
  // App → the night (local date) its nightly exploration was last started.
  // One start per app per night, success or not: a run that fails must not
  // be relaunched every tick until morning — see domains/explorations/schedule.ts.
  nightlyExploration: Record<string, string>;
  // Comments ronin is done with ("issue-<id>"/"review-<id>" -> when) —
  // tracked here rather than by ronin's 👀 on them, which only says "got
  // it" (see processed-comments.ts).
  processedComments: Record<string, string>;
  // The last pass of the automatic deploy (#353, domains/deploys/auto.ts):
  // the batch it published, or why the repo isn't deploying on its own.
  autoDeploy?: AutoDeployState;
  // Issue or PR number -> why ronin last blocked it (notifier.ts), for the
  // dashboard (#65). Today the reason only goes out by
  // email and to the log. Shown only while the work is blocked in the model, so
  // unblocking doesn't need to clear it; old entries are pruned by age.
  blocks: Record<string, BlockRecord>;
  // Issues ronin or the dashboard created that still have to be put in a
  // Linear project or cycle, once the sync creates them there (#101,
  // platform/linear/linear-assign.ts).
  linearPending: LinearPending[];
  // Slice PRs that already got auto-merge by default (auto-merge.ts's
  // autoMergeNewSlicePrs), so taking it off sticks. Undefined means "never
  // seeded": the PRs open then are recorded without it, so turning
  // this on doesn't merge what was already waiting for review.
  autoMergeDefaulted?: number[];
  // The labels already brought into the model (#970, domains/model/pr-flags.ts):
  // ronin:auto-merge, a spec PR's state or its assignment to ronin, and the
  // issues an exploration opened (ronin:propuesta). Read once per repo;
  // ronin doesn't read or write them after that.
  labelsImported?: LabelsImported[];
  // PR number -> the approval given in ronin to a PR GitHub doesn't let its
  // approver approve (#658: one's own, in personal mode): the head it was
  // given on, who and when. Auto-merge, the merge and a spec's start count
  // it while the PR is still on that head, like an approval on GitHub.
  ownApprovals: Record<string, OwnApproval>;
  // Whether the repo runs CI (it has a GitHub Actions workflow), and when
  // that was read: each tick is a process of its own, and asks again only
  // once it's old (rememberedRepoCi).
  repoCi?: { at: string; value: boolean };
}

export type LabelsImported = 'auto-merge' | 'spec' | 'proposals';

export interface OwnApproval {
  sha: string;
  by: string;
  at: string;
}

export interface AutoDeployState {
  at: string;
  // Why no batch went out, in words; null when nothing stood in the way.
  problem: string | null;
  // The last batch it published.
  tag?: string;
  // The PRs it left out, each with the last release it didn't apply on
  // (`<pr>@<tag>`): the team hears of each once (#838).
  skipped?: string[];
}

export interface LinearPending {
  number: number;
  // Set whatever the Linear issue already has (a choice made in the dashboard)…
  projectId?: string;
  cycleId?: string;
  // …or only if it has no project yet: the exploration's (name or id, from
  // repos.json), or the one of the issue it came from.
  projectName?: string;
  fromIssue?: number;
  since: string;
  attempts?: number;
}

export interface BlockRecord {
  reason: string;
  // What Métricas groups it by (#839), in the model's block.
  cause?: BlockCause;
  url: string;
  prUrl?: string;
  excerpt?: string;
  // What a run that stopped left for a person (#1189): an answer (its
  // questions, if it asked any) or something to do (a task). And the slice
  // of a work with several that stopped.
  waitingFor?: 'answer' | 'task';
  questions?: BlockQuestion[];
  slice?: { index: number; title: string };
  at: string;
}

export interface BlockQuestion {
  text: string;
  options: string[];
}

// How the tick names a work and what it writes of it in the model: its
// target, branch and URLs, its state, attempts and slices.
import type { TrackingIssue } from '@platform/github/github.js';
import type { TaskIssue } from '@domains/develop/slices/types.js';
import type { BranchId } from '@domains/model/types.js';
import { branchIdOf } from '@domains/model/stack.js';
import { config, LABEL_DIRECT_ISSUE, LABEL_MANAGED, LABEL_STACK_PRS, LABEL_STATES, type SpecStatus } from '@platform/config/config.js';
import { modelWrites } from '@domains/model/writes.js';
import type { ModelSlice } from '@domains/model/types.js';
import type { WorkTarget, WorkingWork } from '@domains/model/types.js';
import { activeRepo } from '@platform/agents/repo-context.js';

// How the model, the branches and the logs name a work (#501, B6a): its
// GitHub issue's number on GitHub Issues; its ref and its key on another
// tracker.
export const targetOf = (issue: TrackingIssue): WorkTarget => issue.number ?? issue.work!.ref;
export const branchOf = (issue: TrackingIssue): BranchId => issue.number ?? branchIdOf(issue.work!.key);
export const nameOf = (issue: TrackingIssue): string => (issue.number !== null ? `issue #${issue.number}` : issue.work!.key);
export const keyOf = (issue: TrackingIssue): string => issue.work?.key ?? `${activeRepo().productRepo}#${issue.number}`;
// The task's issue (prompts.ts).
export const taskIssueOf = (issue: TrackingIssue): TaskIssue => ({
  number: issue.number,
  target: targetOf(issue),
  branch: branchOf(issue),
  key: keyOf(issue),
  ...(issue.workId ? { workId: issue.workId } : {}),
});
// What a review run on a PR of the work says of its issue.
export const reviewIssueOf = (issue: TrackingIssue) => ({
  issueNumber: issue.number,
  issueKey: keyOf(issue),
  ...(issue.workId ? { workId: issue.workId } : {}),
});

export function prUrl(prNumber: number): string {
  return `https://github.com/${activeRepo().productRepo}/pull/${prNumber}`;
}

// The work's state, in the model (#501, plan B, B2c): the labels go out
// from it, by the outbox, as its reflection. Blocked opens the block
// notifyBlocker just recorded.
export async function setState(work: WorkTarget, state: SpecStatus): Promise<void> {
  await modelWrites().state(work, state);
}

// Done: its reflection closes the issue.
export async function finish(work: WorkTarget): Promise<void> {
  await setState(work, 'done');
}

// One more attempt on a slice's PR, in the model; returns the attempts.
export async function countAttempt(work: WorkTarget, prNumber: number): Promise<number> {
  return modelWrites().countChangeAttempt(work, prNumber, 1);
}

// One attempt back: it didn't get to run (claude out of quota).
export async function uncountAttempt(work: WorkTarget, prNumber: number): Promise<void> {
  await modelWrites().countChangeAttempt(work, prNumber, -1);
}

// Takes the issue's work for this runner, in the model.
export async function claim(work: WorkTarget): Promise<boolean> {
  return modelWrites().claim(work, config.runnerId);
}

// The work's tasks, from the model (B3): the issue's checklist is only
// their reflection.
export async function getSlices(work: WorkTarget): Promise<ModelSlice[]> {
  return modelWrites().slices(work);
}

export function issueUrl(issueNumber: number): string {
  return `https://github.com/${activeRepo().productRepo}/issues/${issueNumber}`;
}

// Bare branch name a bottom-of-stack PR's base should point at, e.g.
// "origin/main" -> "main" — this codebase always uses "origin" as the
// remote name elsewhere too (see worktree.ts).
export function rootBranchName(): string {
  return (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');
}

// What the tick reads of an issue, from its work: the labels it used to
// read from GitHub are what the work says (#501, plan B, B2b). A work that
// didn't come from a spec and was never planned is a direct issue
// (fix-issue, its one slice): one that went through a /spec has the plan's
// slices, whatever its origin (a portal request, an assigned issue);
// its attempts and whether its slices stack are the work's.
export function trackingIssueOf(
  work: Pick<WorkingWork, 'number' | 'title' | 'url' | 'origin' | 'options' | 'attempts'> & Partial<Pick<WorkingWork, 'ref' | 'key' | 'workId'>>,
): TrackingIssue {
  if (work.number === null && (!work.ref || !work.key)) throw new Error(`un trabajo sin issue de GitHub necesita su referencia y su clave`);
  return {
    number: work.number,
    title: work.title,
    url: work.url ?? (work.number !== null ? issueUrl(work.number) : ''),
    ...(work.number === null ? { work: { ref: work.ref!, key: work.key! } } : {}),
    ...(work.workId ? { workId: work.workId } : {}),
    labels: [
      LABEL_MANAGED,
      LABEL_STATES['in-progress'],
      ...(work.origin !== 'spec' && work.options.planned !== true ? [LABEL_DIRECT_ISSUE] : []),
      ...(work.options.stackPrs ? [LABEL_STACK_PRS] : []),
      ...(work.attempts > 0 ? [`ronin:attempts-${work.attempts}`] : []),
    ],
  };
}

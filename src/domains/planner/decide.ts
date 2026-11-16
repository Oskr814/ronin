import type { ChangeState, TaskState, WorkOrigin } from '@platform/db/schema.js';
import type { ReviewDecision } from '@platform/integrations/contract/code.js';

// What the planner decides about a work (#501, S3 step 3): a pure function
// of what it knows of the work right now (the snapshot), with no GitHub and
// no database, so every case is a row of a table in its tests. Reading the
// snapshot (snapshot.ts) and carrying out what it decides are elsewhere.
//
// It decides what the tick's issue path decides today (tick.ts's
// the tick's old issue path, gone since plan B's B2a), case by case, in the same order:
// - With no change open: start the next task, plan again, block, or finish.
// - Each open change, from the bottom of the stack up: wait (and why), run
//   the internal review, fix-review or fix-e2e, or block, which stops there.
// - With stackPrs, also the next task while the stack is open.
// An agent's run waits instead when the agent has no quota (#508).
// Before all that, what was asked from the tablero on an open change (an
// adjustment, the answers to its questions, #446) is answered, and nothing
// else: the run may push, so the rest is decided again after it, as the
// tick reads the PR again (§8 step 4).

export interface Limits {
  // fix-review attempts on a change.
  slice: number;
  // The same CI failure coming back, and attempts when the checks can't say why.
  e2eRetries: number;
  // fix-e2e attempts on a change, each failing differently.
  e2eHard: number;
  // Passes with the checks still running.
  checksPending: number;
  // Passes waiting for the bottom change's base to be the root branch.
  retarget: number;
}

export type ChecksState = 'passing' | 'pending' | 'failing';

// Why the checks of a change fail, read only when the decision needs it.
export interface Failure {
  // Every failing check failed because the repo's Actions minutes ran out
  // (#474): nothing in the code to fix.
  outOfMinutes: boolean;
  // Its fingerprint (failure-signature.ts); null when the checks can't be read.
  signature: string | null;
  // How many times that signature was seen before.
  seen: number;
}

export interface ChangeView {
  // Its key in the code integration: owner/repo#N.
  key: string;
  // The position of its task.
  position: number;
  base: string;
  draft: boolean;
  checks: ChecksState;
  reviewDecision: ReviewDecision | null;
  // Somebody's request for changes is on the head commit, not an older one.
  changesOnHead: boolean;
  attempts: number;
  checksPendingCount: number;
  internalReviewDue: boolean;
  failure?: Failure;
  // What was asked from the tablero on it and waits for an answer.
  requests: number;
}

export interface TaskView {
  position: number;
  state: TaskState;
  // The state of its change; null without one.
  changeState: ChangeState | null;
}

export interface WorkSnapshot {
  origin: WorkOrigin;
  // The next task starts while the stack is still open.
  stackPrs: boolean;
  // The work comes from a spec whose plan can run again.
  hasSpec: boolean;
  tasks: TaskView[];
  // The open ones, from the bottom of the stack up.
  changes: ChangeView[];
  rootBranch: string;
  // The agent can run now.
  quota: boolean;
}

export type WaitReason = 'draft' | 'base' | 'approved' | 'old_review' | 'quota' | 'turn' | 'checks_running' | 'actions_minutes' | 'review';

export type BlockReason =
  | 'empty_checklist'
  | 'orphan_task'
  | 'base_not_root'
  | 'review_not_converging'
  | 'checks_never_reported'
  | 'checks_failing'
  | 'same_failure'
  | 'not_converging';

// What a wait or an agent's run counts: an attempt of the change, or one
// more pass with its checks running.
export type Count = 'attempts' | 'checks_pending';

export type Action =
  | { kind: 'start_task'; position: number }
  | { kind: 'plan' }
  | { kind: 'finish' }
  // What it counts before blocking, as the tick does: the attempt that
  // went over the limit, and the failure that came back.
  | { kind: 'block'; reason: BlockReason; change?: string; count?: Count; signature?: string }
  | { kind: 'wait'; reason: WaitReason; change?: string; count?: Count }
  | { kind: 'internal_review'; change: string }
  | { kind: 'fix_review'; change: string }
  | { kind: 'fix_checks'; change: string; signature: string | null }
  // Answer what was asked from the tablero on it.
  | { kind: 'answer'; change: string }
  // Deciding needs why its checks fail: read it and decide again.
  | { kind: 'read_failure'; change: string };

export function decide(work: WorkSnapshot, limits: Limits): Action[] {
  // From the bottom up, as the tick. Without quota they wait in line, and
  // the rest is decided as if they weren't there.
  const asked = work.quota ? work.changes.filter((c) => !c.draft && c.requests > 0) : [];
  if (asked.length > 0) return asked.map((c) => ({ kind: 'answer', change: c.key }));

  if (work.changes.length === 0) return [withoutChanges(work)];

  const actions: Action[] = [];
  const [bottom] = work.changes;
  for (const change of work.changes) {
    const action = decideChange(work, change, change === bottom, limits);
    actions.push(action);
    if (action.kind === 'block' || action.kind === 'read_failure') return actions;
  }

  const next = work.stackPrs ? nextTask(work) : null;
  if (next !== null) actions.push(agent(work, { kind: 'start_task', position: next }));

  return actions;
}

function withoutChanges(work: WorkSnapshot): Action {
  const next = nextTask(work);
  if (next !== null) return agent(work, { kind: 'start_task', position: next });

  // The plan or the seed never got to write the tasks.
  if (work.tasks.length === 0) return work.hasSpec ? agent(work, { kind: 'plan' }) : { kind: 'block', reason: 'empty_checklist' };

  // Nothing open and something left to merge: a change was closed without merging.
  if (work.tasks.some((t) => t.state !== 'merged' && t.state !== 'discarded')) return { kind: 'block', reason: 'orphan_task' };

  return { kind: 'finish' };
}

// The first task that never had a change.
function nextTask(work: WorkSnapshot): number | null {
  const task = work.tasks.find((t) => t.state === 'pending' && t.changeState === null);

  return task?.position ?? null;
}

function decideChange(work: WorkSnapshot, change: ChangeView, isBottom: boolean, limits: Limits): Action {
  const key = change.key;
  if (change.draft) return { kind: 'wait', reason: 'draft', change: key };

  if (isBottom) {
    // Its base is still a merged slice's branch: the retarget didn't run yet.
    if (change.base !== work.rootBranch) {
      return change.attempts + 1 > limits.retarget
        ? { kind: 'block', reason: 'base_not_root', change: key, count: 'attempts' }
        : { kind: 'wait', reason: 'base', change: key, count: 'attempts' };
    }

    // ronin reviews its own code once CI is green on the head, before a
    // person's approval counts.
    if (change.checks === 'passing' && change.reviewDecision !== 'changes_requested' && change.internalReviewDue) {
      return agent(work, { kind: 'internal_review', change: key });
    }

    // A person merges it.
    if (change.checks === 'passing' && change.reviewDecision === 'approved') return { kind: 'wait', reason: 'approved', change: key };
  }

  if (change.reviewDecision === 'changes_requested') {
    // Already answered by a push: it waits for the person to look again.
    if (!change.changesOnHead) return { kind: 'wait', reason: 'old_review', change: key };
    if (!work.quota) return { kind: 'wait', reason: 'quota', change: key };

    return change.attempts + 1 > limits.slice
      ? { kind: 'block', reason: 'review_not_converging', change: key, count: 'attempts' }
      : { kind: 'fix_review', change: key };
  }

  // Only the bottom change runs CI against the root branch.
  if (!isBottom) return { kind: 'wait', reason: 'turn', change: key };

  if (change.checks === 'pending') {
    return change.checksPendingCount + 1 > limits.checksPending
      ? { kind: 'block', reason: 'checks_never_reported', change: key, count: 'checks_pending' }
      : { kind: 'wait', reason: 'checks_running', change: key, count: 'checks_pending' };
  }

  if (change.checks === 'failing') return failingChecks(work, change, limits);

  return { kind: 'wait', reason: 'review', change: key };
}

// docs/BLOCKING.md: the same failure coming back, or too many attempts
// each failing differently; without a signature, attempts alone.
function failingChecks(work: WorkSnapshot, change: ChangeView, limits: Limits): Action {
  const key = change.key;
  if (!work.quota) return { kind: 'wait', reason: 'quota', change: key };
  if (!change.failure) return { kind: 'read_failure', change: key };
  if (change.failure.outOfMinutes) return { kind: 'wait', reason: 'actions_minutes', change: key };

  const attempts = change.attempts + 1;
  const { signature } = change.failure;
  if (signature === null) {
    return attempts > limits.e2eRetries
      ? { kind: 'block', reason: 'checks_failing', change: key, count: 'attempts' }
      : { kind: 'fix_checks', change: key, signature };
  }

  if (change.failure.seen + 1 > limits.e2eRetries) return { kind: 'block', reason: 'same_failure', change: key, count: 'attempts', signature };
  if (attempts > limits.e2eHard) return { kind: 'block', reason: 'not_converging', change: key, count: 'attempts', signature };

  return { kind: 'fix_checks', change: key, signature };
}

function agent(work: WorkSnapshot, action: Action): Action {
  if (work.quota) return action;

  return { kind: 'wait', reason: 'quota', ...('change' in action ? { change: action.change } : {}) };
}

// An action in a few words, for the log: what it is, why and on which change.
export function describeAction(action: Action): string {
  const why = 'reason' in action ? `:${action.reason}` : '';
  const where = 'change' in action && action.change ? ` ${action.change}` : 'position' in action ? ` tarea ${action.position}` : '';

  return `${action.kind}${why}${where}`;
}

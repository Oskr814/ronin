import type { WorkSnapshot, Limits, Action, ChangeView } from './types.js';

// What the planner decides about a work (#501, S3 step 3): a pure function
// of what it knows of the work right now (the snapshot), with no GitHub and
// no database, so every case is a row of a table in its tests. Reading the
// snapshot (snapshot.ts) and carrying out what it decides are elsewhere.
//
// It decides what the tick's issue path decides today (tick.ts's
// the tick's old issue path, gone since plan B's B2a), case by case, in the same order:
// - What a task's run left for ronin to publish, before anything else (#1220).
// - With no change open: start the next task, plan again, block, or finish.
// - Each open change, from the bottom of the stack up: wait (and why), run
//   the internal review or fix-e2e, or block, which stops there. A review
//   asking for changes waits for a request from the tablero (#836).
// - With stackPrs, also the next task while the stack is open.
// While its plan has yet to leave the slices, no task starts and the work
// doesn't finish: what it has is from before the plan.
// An agent's run waits instead when the agent has no quota (#508).
// A paused work (#973) waits whole: it runs nothing and counts nothing, and
// only finishes, when what's left was merged by hand meanwhile.
// Before all that, what was asked from the tablero on an open change (an
// adjustment, the answers to its questions, #446) is answered, and nothing
// else: the run may push, so the rest is decided again after it, as the
// tick reads the PR again (§8 step 4).

export function decide(work: WorkSnapshot, limits: Limits): Action[] {
  if (work.paused) return [paused(work)];

  // From the bottom up, as the tick. Without quota they wait in line, and
  // the rest is decided as if they weren't there.
  const asked = work.quota ? work.changes.filter((c) => !c.draft && c.requests > 0) : [];
  if (asked.length > 0) return asked.map((c) => ({ kind: 'answer', change: c.key }));

  // What a task's run left goes out first (#1220): until then, nothing of
  // the work starts, as the next task of a stack starts from that branch.
  // Its internal review goes first, as an agent's run.
  if (work.tasks.some((t) => t.staged === 'review')) return [agent(work, { kind: 'publish' })];
  if (work.tasks.some((t) => t.staged)) return [{ kind: 'publish' }];

  if (work.changes.length === 0) return [withoutChanges(work)];

  const actions: Action[] = [];
  const [bottom] = work.changes;
  for (const change of work.changes) {
    const action = decideChange(work, change, change === bottom, limits);
    actions.push(action);
    if (action.kind === 'block' || action.kind === 'read_failure') return actions;
  }

  const next = work.stackPrs && work.plan === null ? nextTask(work) : null;
  if (next !== null) actions.push(agent(work, { kind: 'start_task', position: next }));

  return actions;
}

function paused(work: WorkSnapshot): Action {
  const done = work.plan === null && work.tasks.length > 0 && work.tasks.every((t) => t.state === 'merged' || t.state === 'discarded');

  return work.changes.length === 0 && done ? { kind: 'finish' } : { kind: 'wait', reason: 'paused' };
}

function withoutChanges(work: WorkSnapshot): Action {
  if (work.plan === 'running') return { kind: 'wait', reason: 'plan' };
  if (work.plan === 'due') return agent(work, { kind: 'plan' });
  // The plan or the seed never got to write the tasks.
  if (work.plan === 'ended' || work.tasks.length === 0) return { kind: 'block', reason: 'empty_checklist' };

  const next = nextTask(work);
  if (next !== null) return agent(work, { kind: 'start_task', position: next });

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

  // A person asked for changes in a review (#836): ronin doesn't take it on
  // its own. A change is asked of the PR's companion, in its workshop, or
  // comes in as a request from the tablero; until then it waits.
  if (change.reviewDecision === 'changes_requested') return { kind: 'wait', reason: 'changes_requested', change: key };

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

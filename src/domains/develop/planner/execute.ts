import type { Action, WorkSnapshot, Effects } from './types.js';

// Carries out what the planner decided (#501, S3 step 3). The order and the bookkeeping are the
// tick's: what a wait counts, the counter of checks still running cleared once they concluded, the
// block of a wait for the quota in the model. Each effect is the caller's:
// the tick writes the model (domains/model/writes.ts, plan B's B2c), and the
// tracker shows it by the outbox.

export async function execute(work: WorkSnapshot, actions: Action[], effects: Effects): Promise<void> {
  // Concluded, pass or fail: a later wait on the same change starts with
  // its full patience.
  for (const change of work.changes) {
    if (change.checks !== 'pending' && change.checksPendingCount > 0) await effects.resetChecksPending(change.key);
  }

  for (const action of actions) {
    switch (action.kind) {
      case 'wait':
        if (action.count && action.change) await effects.count(action.change, action.count);
        if (action.reason === 'quota') await effects.waitQuota(action.change ?? null);
        break;
      case 'block':
        if (action.count && action.change) await effects.count(action.change, action.count);
        await effects.block(action.reason, action.change ?? null);
        return;
      case 'start_task':
        await effects.startTask(action.position);
        break;
      case 'publish':
        await effects.publish();
        break;
      case 'plan':
        await effects.plan();
        break;
      case 'finish':
        await effects.finish();
        break;
      case 'internal_review':
        await effects.internalReview(action.change);
        break;
      case 'answer':
        await effects.answer(action.change);
        break;
    }
  }
}

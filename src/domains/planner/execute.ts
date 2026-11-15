import type { Action, BlockReason, Count, WorkSnapshot } from './decide.js';

// Carries out what the planner decided (#501, S3 step 3, with
// `"model": { "decide": true }`). The order and the bookkeeping are the
// tick's: what a wait counts, the attempt and the failure counted before
// fix-review or fix-e2e (and taken back if the quota cut it before it ran),
// the counter of checks still running cleared once they concluded, the
// block of a wait for the quota in the model. Each
// effect is the caller's: today the same GitHub writes the tick makes, which
// also write the model through the double write.

export interface Effects {
  startTask(position: number): Promise<void>;
  plan(): Promise<void>;
  finish(): Promise<void>;
  block(reason: BlockReason, change: string | null): Promise<void>;
  internalReview(change: string): Promise<void>;
  fixReview(change: string): Promise<void>;
  fixChecks(change: string): Promise<void>;
  // What was asked from the tablero on the change.
  answer(change: string): Promise<void>;
  count(change: string, what: Count): Promise<void>;
  uncount(change: string): Promise<void>;
  recordFailure(change: string, signature: string): Promise<void>;
  forgetFailure(change: string, signature: string): Promise<void>;
  resetChecksPending(change: string): Promise<void>;
  // It waits for the agent's quota: its block in the model (quota-blocks.ts).
  waitQuota(change: string | null): Promise<void>;
  // The agent didn't get to run: out of quota (#508).
  isQuotaCut(error: unknown): boolean;
}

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
        if (action.signature && action.change) await effects.recordFailure(action.change, action.signature);
        await effects.block(action.reason, action.change ?? null);
        return;
      case 'start_task':
        await effects.startTask(action.position);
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
      case 'fix_review':
        await effects.count(action.change, 'attempts');
        await counted(effects, action.change, null, () => effects.fixReview(action.change));
        break;
      case 'fix_checks':
        await effects.count(action.change, 'attempts');
        if (action.signature) await effects.recordFailure(action.change, action.signature);
        await counted(effects, action.change, action.signature, () => effects.fixChecks(action.change));
        break;
      case 'answer':
        await effects.answer(action.change);
        break;
      case 'read_failure':
        throw new Error(`el planificador no terminó de decidir: le falta por qué fallan los checks de ${action.change}`);
    }
  }
}

// An agent's run whose attempt was counted before it: cut by the quota, it
// doesn't count. The error goes on to the caller either way.
async function counted(effects: Effects, change: string, signature: string | null, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (effects.isQuotaCut(error)) {
      await effects.uncount(change);
      if (signature) await effects.forgetFailure(change, signature);
    }
    throw error;
  }
}

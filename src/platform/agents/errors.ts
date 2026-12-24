import type { ClaudeWindow, LimitReset } from '../claude/claude-usage.js';

// What a task's caller gets when its agent didn't do the work, whatever
// agent it ran on (#501, §4): runAgentTask turns the contract's errors and
// results into these, so the tick, the portal and the rest react the same
// way they always did.

// The agent's account ran out of quota. `resetAt`: when it comes back, from
// the window that ran out (the 5-hour one or the week's) when that's known,
// or an hour from now when nothing said (`estimated`). Without either (a
// run on an API key), unknown. `gated`: the agent didn't even start,
// because the quota registry already had the account out
// (platform/quotas/gate.ts, #508); without it, the run started and the
// limit cut it.
export class AgentQuotaError extends Error {
  readonly resetAt?: string;
  readonly window?: ClaudeWindow;
  readonly estimated?: true;
  readonly gated?: true;
  // Not the quota but the account's login, lost (#921, agent-login.ts):
  // it waits the same way, until someone signs it in again.
  // Or the model of its level, no longer in the account (#1137,
  // run-model.ts): it waits until someone chooses another one, as
  // `resource` (model:<agent>:<account>:<model>), not the account's quota.
  // Or the agent's program, not installed yet (#1381, program/).
  readonly reason?: 'login' | 'model' | 'program';
  readonly hint?: string;
  readonly resource?: string;

  constructor(
    message: string,
    reset: Partial<LimitReset> & { gated?: boolean; reason?: 'login' | 'model' | 'program'; hint?: string; resource?: string } = {},
  ) {
    super(message);
    if (reset.reason) this.reason = reset.reason;
    if (reset.resource) this.resource = reset.resource;
    if (reset.hint) this.hint = reset.hint;
    if (reset.resetAt) this.resetAt = reset.resetAt;
    if (reset.window) this.window = reset.window;
    if (reset.estimated) this.estimated = true;
    if (reset.gated) this.gated = true;
  }
}

// The run went past its time and was killed. Its own class so the run
// record can tell a timeout from any other failure (run-record.ts).
export class AgentTimeoutError extends Error {}

// A person cancelled the run (#1192). Its work is paused, so nothing reads
// it as a failure: once resumed, what the run did starts again.
export class AgentCancelledError extends Error {}

export const isCancelled = (error: unknown): error is AgentCancelledError => error instanceof AgentCancelledError;

// The run didn't get to do its work, and not for the work's fault: no
// attempt counts, and it's done again later.
export const isRunCut = (error: unknown): boolean => error instanceof AgentQuotaError || isCancelled(error);

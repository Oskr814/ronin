import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { lastRunOf } from '@platform/agents/runs.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { quotaWait } from '@platform/quotas/gate.js';
import { readLocalState } from '@platform/state/local-state.js';
import { TABLERO_MENTION_KINDS } from '@platform/commands/mentions.js';
import { waitingCommands } from '@platform/commands/store.js';
import type { PlannerDeps } from '@domains/develop/planner/types.js';

// What the planner decides with in the active repo (#501): the model, the
// code integration, the counters, the quota and the limits. The planner is
// the only path of an issue's job since plan B's step B2a: the tick's old
// path and the shadow that compared it with the planner are gone.

// What the planner reads with, in the active repo. `requests`: whether it
// reads what was asked from the tablero on each PR; not when the tick
// answers it (with orders in comments, or once answered in this pass).
export function plannerDeps(hasSpec: () => Promise<boolean>, opts: { requests?: boolean } = {}): PlannerDeps {
  const db = getDb();

  const registry = connectionRegistry();
  const repo = activeRepo().productRepo;

  return {
    ...(opts.requests ? { requests: async (prNumber: number) => (await waitingCommands(db, repo, prNumber, TABLERO_MENTION_KINDS)).length } : {}),
    db,
    repo,
    rootBranch: (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, ''),
    code: (connectionId) => registry.resolve(connectionId, 'code'),
    counters: readLocalState,
    hasSpec: async () => hasSpec(),
    planRun: (work) => lastRunOf(db, { repo, taskType: 'plan', workId: work.id, issueNumber: work.issueNumber }),
    quota: async () => !(await quotaWait()),
    limits: {
      checksPending: config.checksPendingRetryLimit,
      retarget: config.retargetRetryLimit,
    },
  };
}

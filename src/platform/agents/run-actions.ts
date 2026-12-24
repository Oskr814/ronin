import { checkoutState, executeAction, type RunCheckout, type RunTools } from '../actions/executors.js';
import type { RunScope } from '../actions/catalog.js';
import { startActionsServer, type ActionsServer } from '../actions/server.js';
import { remoteBranchOf } from '../git/ronin-branch.js';
import { host } from '../host/host.js';
import { log } from '../logger.js';
import type { PreparedTask } from './agent-task-types.js';
import { activeRepo, withActiveRepo } from './repo-context.js';

// What the agent is told about the trailer, in personal mode.
export function runTrailerRule(trailer: string): string {
  return `Every commit you make ends its message with this line, as a git trailer after a blank line: "${trailer}". It tells your commits from the developer's, who works with the same GitHub account; a push of a commit without it is refused.`;
}

// The run's actions server, scoped to it: every action runs as ronin, in
// the run's repo, whatever async context the request arrives in.
export async function startRunActions(
  scope: NonNullable<PreparedTask['actions']>,
  checkout: RunCheckout,
  tools: RunTools,
  label: string,
  trailer?: string,
): Promise<ActionsServer> {
  const { push, ...rest } = scope;
  const runScope: RunScope = { ...rest, startSha: await checkout.git(['rev-parse', 'HEAD']), ...(trailer ? { trailer } : {}) };
  if (push?.mode === 'branch') {
    // Its base as a commit, and what its branch had on origin, if anything (the only thing a push may replace).
    const base = push.baseRef.startsWith('origin/') ? push.baseRef : `origin/${push.baseRef}`;
    const remoteSha = await host()
      .exec('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${remoteBranchOf(scope.headRef!)}`], { cwd: checkout.repo })
      .then(
        ({ stdout }) => stdout.trim(),
        () => null,
      );
    runScope.push = { mode: 'branch', baseSha: await checkout.git(['rev-parse', base]), remoteSha };
  } else if (push) runScope.push = push;
  const repo = activeRepo();
  return startActionsServer({
    scope: runScope,
    label,
    checkout: () => checkoutState(checkout, runScope),
    execute: (action) => withActiveRepo(repo, () => executeAction(runScope, checkout, action, tools)),
  });
}

// A run that ends without result.report did its work anyway — the actions
// it took are already on GitHub — so it isn't failed for it: it's left in
// the log, with what was refused.
export function logActions(server: ActionsServer, label: string, allowed: readonly string[]): void {
  const refused = server.calls.filter((c) => c.outcome !== 'ok');
  const report = server.report();
  log.info(`${label}: ${server.calls.length} acción(es), ${refused.length} rechazada(s)${report ? ` — ${report.summary}` : ''}`);
  // Only a run that has result.report is expected to end with it.
  if (!report && allowed.includes('result.report')) log.error(`${label} terminó sin result.report`);
}

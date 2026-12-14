import type { AgentTask as ContractTask, AgentWorkspace } from '../integrations/contract/agent.js';
import { log } from '../logger.js';
import { runOn } from './agent-task.js';
import { leaseAgentUser, releaseAgentUser } from './agent-user.js';
import { repoAgent } from './repo-agent.js';

// A short call to the repo's agent aside from any run (#994): a commit
// subject. It goes with the same account and environment a run would: as
// an agent's user, with its HOME and the account's token, when there are
// such users; otherwise as ronin, in `dir`, with the account's own login.
// No run record, and a login it finds lost isn't recorded on the account
// (AgentTask.aside): the caller has its fallback, and other runs go on.
//
// As an agent's user it runs in that user's home, not in `dir`: it may not
// be able to enter it, and a call without tools needs nothing from there.
export async function askAside(task: Omit<ContractTask, 'runId' | 'aside'> & { label: string }, dir: string): Promise<string> {
  const user = await leaseAgentUser(task.label);
  try {
    const workspace: AgentWorkspace = user ? { path: user.home, env: { HOME: user.home }, runAs: user } : { path: dir };

    return await runOn(repoAgent(), { ...task, runId: task.label, aside: true }, workspace);
  } finally {
    await releaseAgentUser(user).catch((error) => log.error(`${task.label}: no se pudo liberar el usuario ${user?.name}`, error));
  }
}

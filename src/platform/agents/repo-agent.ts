import { accountName } from '../claude/claude-usage.js';
import { config } from '../config/config.js';
import { ClaudeAgent } from '../integrations/claude/agent.js';
import type { AgentIntegration } from '../integrations/contract/agent.js';
import { claudeQuotaKey } from '../integrations/claude/quota.js';
import { activeRepo, type RepoEntry } from './repo-context.js';

// The agent a repo's tasks run on (#501, S3): the Claude account of its
// repos.json entry (claudeConfigDir), or ronin's default one, behind the
// agent role's contract. Built here from the repo, not resolved from the
// workspace's connections, because the tick doesn't need the model to run
// its agents; when works are assigned to an agent from ronin (S4), it comes
// from the registry instead.

type AccountOf = Pick<RepoEntry, 'claudeConfigDir'> | null;

// The account: its name in the registry, and the directory of its `claude
// login`. Outside a repo, the default account.
export function repoAccount(entry: AccountOf = repoOrNone()): { account: string; claudeConfigDir: string } {
  const claudeConfigDir = entry?.claudeConfigDir ?? config.claudeConfigDir ?? '';

  return { account: accountName(claudeConfigDir), claudeConfigDir };
}

// Its quota in the registry (platform/quotas/quotas.ts).
export function repoAgentResource(entry: AccountOf = repoOrNone()): string {
  return claudeQuotaKey(repoAccount(entry).account);
}

export function repoAgent(entry: AccountOf = repoOrNone()): AgentIntegration {
  const { account, claudeConfigDir } = repoAccount(entry);

  return new ClaudeAgent({
    connectionId: `claude:${account}`,
    account,
    claudeConfigDir,
    command: config.claudeCommand,
    timeoutMs: config.agentTaskTimeoutMs,
  });
}

function repoOrNone(): RepoEntry | null {
  try {
    return activeRepo();
  } catch {
    return null;
  }
}

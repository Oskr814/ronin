import { claudeModel } from '../integrations/claude/model-name.js';
import { agentModelsOf } from './agent-models.js';
import { accountName } from '../claude/claude-usage.js';
import { config } from '../config/config.js';
import { ClaudeAgent } from '../integrations/claude/agent.js';
import { CodexAgent } from '../integrations/codex/agent.js';
import type { AgentIntegration } from '../integrations/contract/agent.js';
import { agentQuotaKey } from './agent-names.js';
import { activeRepo, type RepoEntry } from './repo-context.js';

// The agent a repo's tasks run on (#501, S3; #921): its workspace's
// default agent, Claude's or Codex's account, behind the agent role's
// contract. With a database the entry already carries that agent and its
// model (#713, reposInDb), so this stays synchronous and doesn't ask the
// registry. Without one, ronin's default Claude account.

type AccountOf = Pick<RepoEntry, 'claudeConfigDir' | 'claudeAccount' | 'codex'> | null;

export interface RepoAccount {
  // Which agent: 'claude' or 'codex'.
  kind: string;
  // Its name in the registry.
  account: string;
  // A Claude account's `claude login`; '' for a Codex one.
  claudeConfigDir: string;
}

// The account. Outside a repo, the default one.
export function repoAccount(entry: AccountOf = repoOrNone()): RepoAccount {
  if (entry?.codex) return { kind: 'codex', account: entry.codex.account, claudeConfigDir: '' };

  // A gateway's (#1302): its account by name, no folder.
  if (entry?.claudeAccount) return { kind: 'claude', account: entry.claudeAccount, claudeConfigDir: '' };

  const claudeConfigDir = entry?.claudeConfigDir ?? config.claudeConfigDir ?? '';

  return { kind: 'claude', account: accountName(claudeConfigDir), claudeConfigDir };
}

// Its quota in the registry (platform/quotas/quotas.ts).
export function repoAgentResource(entry: AccountOf = repoOrNone()): string {
  const { kind, account } = repoAccount(entry);

  return agentQuotaKey(kind, account);
}

export function repoAgent(entry: AccountOf = repoOrNone()): AgentIntegration {
  if (entry?.codex) {
    const { account } = entry.codex;

    return new CodexAgent({
      connectionId: `codex:${account}`,
      account,
      codexHome: entry.codex.home,
      command: config.codexCommand,
      timeoutMs: config.agentTaskTimeoutMs,
      // Its medium and small sizes run on the account's small model (#1048).
      listed: async () => (await agentModelsOf('codex', account))?.models ?? [],
    });
  }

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

// A model of ronin's (a size, model-size.ts) as the repo's agent calls it,
// for a prompt that names it (#1048): Claude's alias. Codex names its
// subagents' models itself (codexSizes), so a size goes as it is.
export function agentModelName(model: string, entry: AccountOf = repoOrNone()): string {
  return entry?.codex ? model : claudeModel(model);
}

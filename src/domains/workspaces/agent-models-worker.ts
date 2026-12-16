// The models of an agent account asked (#1019), in its own process: started
// from Ajustes (agent-models.ts), in the runner, where the accounts' runs
// go, and a Claude account's plan with them (#1050). What the agent answered
// is kept on the account
// (platform/agents/agent-models.ts); the page reads it there.
import { runWorker, workerRequest } from '@platform/workers/run.js';
import { config } from '@platform/config/config.js';
import { readAgentModels } from '@platform/agents/agent-models.js';
import { readProfilePlan } from '@platform/claude/claude-profile.js';
import { ClaudeAgent } from '@platform/integrations/claude/agent.js';
import { CodexAgent } from '@platform/integrations/codex/agent.js';
import type { ModelsRequest } from './agent-models.js';

const request = workerRequest<ModelsRequest>();

runWorker(`modelos ${request.account}`, async () => {
  const { integration, account, dir } = request;
  const agent =
    integration === 'codex'
      ? new CodexAgent({ connectionId: `codex:${account}`, account, codexHome: dir, command: config.codexCommand })
      : new ClaudeAgent({ connectionId: `claude:${account}`, account, claudeConfigDir: dir, command: config.claudeCommand });

  // A Claude account's plan too, as Anthropic says it (#1050): before the
  // models, so the page that waits for them finds it read.
  if (integration === 'claude') await readProfilePlan(account);
  await readAgentModels(agent, integration, account);
});

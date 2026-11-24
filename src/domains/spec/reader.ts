import type { AgentUser } from '@platform/agents/agent-user.js';
import { LiveClaude } from '@platform/agents/live-claude.js';
import { PLUGIN_DIR } from '@platform/agents/agent-task.js';
import { agentEffortFor, agentModelFor } from '@platform/config/config.js';

// One question to an agent of its own, read only, in the spec's checkout
// (#772): the reader who'll implement the spec, before its pull request
// opens. It didn't take part in the conversation, which is the point.
export async function readOnce(
  opts: { command: string; cwd: string; user: AgentUser | null; account: string; claudeConfigDir: string; label: string },
  prompt: string,
): Promise<string> {
  const agent = new LiveClaude({
    ...opts,
    model: agentModelFor('review-pr') || undefined,
    effort: agentEffortFor('review-pr') || undefined,
    pluginDir: PLUGIN_DIR,
    tools: ['Read', 'Glob', 'Grep'],
  });
  await agent.start();
  try {
    const result = await agent.ask(prompt, () => {});
    if (!result.ok) throw new Error(result.reply || 'la lectura no respondió');

    return result.reply;
  } finally {
    await agent.stop().catch(() => {});
  }
}

import { EFFORTS, MODELS } from '@platform/config/settings.js';
import { agentModelsOf, offeredModels } from '@platform/agents/agent-models.js';
import { agentModelName, repoAccount } from '@platform/agents/repo-agent.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { AgentModel } from '@platform/integrations/contract/agent.js';
import { codexSizes } from '@platform/integrations/codex/models.js';
import { codexModel } from '@platform/integrations/codex/process.js';
import { readModelsOnce } from '@domains/workspaces/agent-models.js';
import type { ChatOptions } from './types.js';

// The models the chat offers (#959) and the name of the one a session runs
// with, both from the account of the repo's agent: Claude's or Codex's.

// The account's list. A Codex account nobody read yet has none: it's asked
// once (readModelsOnce), and the next read of the chat has it.
//
// Of a gateway's, the ones used (#1353); and `running`, the one the session
// has, though it isn't used any more: it goes on until another is chosen.
export async function modelsOf(entry: RepoEntry | null, running?: string): Promise<ChatOptions['models']> {
  const { kind, account } = repoAccount(entry);
  const known = await agentModelsOf(kind, account);
  const offered = offeredModels(known);
  const removed = known?.models.find((m) => m.value === running && !offered.includes(m));
  const list = removed ? [removed, ...offered] : offered;
  if (list.length)
    return list.map((m) => ({
      id: m.value,
      label: m.name,
      efforts: m.efforts,
      ...(m.older ? { older: true } : {}),
      ...(m.provider ? { provider: m.provider } : {}),
      ...(m === removed ? { removed: true } : {}),
    }));

  if (entry?.codex) readModelsOnce({ integration: 'codex', account, dir: entry.codex.home }, known);

  // An account never read: ronin's names, which are Claude's.
  return kind === 'claude' ? MODELS.map((m) => ({ id: m, label: m, efforts: EFFORTS })) : [];
}

// A model of ronin's (a size, model-size.ts) as the agent's process runs it:
// Claude's alias, or the Codex account's model for that size (codexSizes),
// its default when the size has none. '' when the account's list doesn't say
// which: codex runs its default, the page says «Predeterminado».
export function codexModelName(model: string, listed: readonly AgentModel[]): string {
  return codexModel(model, codexSizes(listed)) ?? listed.find((m) => m.default)?.value ?? '';
}

export async function chatModelName(model: string, entry: RepoEntry | null): Promise<string> {
  if (!entry?.codex) return agentModelName(model, entry);

  return codexModelName(model, (await agentModelsOf('codex', entry.codex.account))?.models ?? []);
}

import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import type { AgentModels } from '@apps/dashboard/src/pages/settings/model.js';

// The models of the agent accounts, as ronin read them last (#1019): one
// read for the page, not one per selector.
export const MODELS_KEY = ['settings', 'models'] as const;

export function useAgentModelLists(enabled = true) {
  return useQuery({
    queryKey: MODELS_KEY,
    enabled,
    queryFn: () => ok(client.api.settings.models.$get()) as Promise<unknown> as Promise<{ lists?: AgentModels[] }>,
  });
}

// One account's ('claude' or 'codex', and its name); null while there's none.
export function useAgentModels(integration: string, account: string | null | undefined): AgentModels | null {
  const lists = useAgentModelLists(Boolean(account));

  return lists.data?.lists?.find((l) => l.integration === integration && l.account === account) ?? null;
}

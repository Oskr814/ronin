import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import type { AgentModels } from '@apps/dashboard/src/pages/settings/model.js';
import { MODELS_KEY } from '../Models/useAgentModels.js';

// What's being picked of a gateway's models (#1353), until it's saved. Kept
// out of the page: saving a level draws it again, and going to change the
// level of a model in use must not lose what was picked.
const drafts = new Map<string, ReadonlySet<string>>();

export function useGatewayPick(slug: string, id: string) {
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(() => drafts.get(id) ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = (next: ReadonlySet<string> | null) => {
    if (next) drafts.set(id, next);
    else drafts.delete(id);
    setError(null);
    setPicked(next);
  };
  // Whether it was saved.
  const save = async (values: ReadonlySet<string>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const next = (await ok(
        client.api.settings.workspaces[':slug'].gateways[':id'].models.$post({ param: { slug, id }, json: { models: [...values] } }),
      )) as unknown as { lists?: AgentModels[] };
      queryClient.setQueryData(MODELS_KEY, next);
      pick(null);

      return true;
    } catch (e) {
      setError((e as Error).message);

      return false;
    } finally {
      setBusy(false);
    }
  };

  return { picked, pick, save, busy, error };
}

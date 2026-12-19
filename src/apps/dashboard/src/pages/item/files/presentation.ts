import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import type { PresentationRow } from '@domains/review/present/types.js';
import { itemParam } from '../model.js';

// A PR presented by ronin (#479), light since #898 part 3: asked for from
// Archivos, and read while it's made. What it leaves are the findings on the
// code (#1149, findings/): the presentation itself isn't shown.

export type { PresentationRow };

export const presentationKey = (key: string) => ['item-presentation', key];

// While it's being made, read again every so often: the live stream says
// when it's done, this is for a dashboard without it.
const MAKING_MS = 4_000;

export interface PresentationRead {
  headSha: string;
  presentation: PresentationRow | null;
}

export function usePresentation(key: string, shown: boolean) {
  return useQuery({
    queryKey: presentationKey(key),
    queryFn: () => ok(client.api.items[':id'].files.presentation.$get({ param: itemParam(key) })) as Promise<PresentationRead>,
    enabled: shown,
    staleTime: 30_000,
    refetchInterval: (q) => (making(q.state.data?.presentation) ? MAKING_MS : false),
  });
}

export const making = (p: PresentationRow | null | undefined) => p?.status === 'pending' || p?.status === 'running';

// Asks for the head's; `again`: made over, even if there's one.
export function useAskPresentation(key: string) {
  const qc = useQueryClient();

  return async (again = false) => {
    const { presentation } = (await ok(client.api.items[':id'].files.presentation.$post({ param: itemParam(key), json: { again } }))) as {
      presentation: PresentationRow;
    };
    qc.setQueryData<PresentationRead>(presentationKey(key), (old) => old && { ...old, presentation });

    return presentation;
  };
}

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';

// A live edit session on a PR's preview (#752), as the dashboard reads and
// drives it: opening one (the preview's tab, the Acciones menu), what it
// left pending (the Preview tab, Archivos), and finishing or discarding it.

export interface LiveRequest {
  n: number;
  text: string;
  pick: { label: string } | null;
  status: 'working' | 'done' | 'stopped' | 'failed' | 'undone';
  steps: string[];
  reply: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface LiveFile {
  path: string;
  status: 'added' | 'modified' | 'removed';
  additions: number;
  deletions: number;
  patch?: string;
  requests: number[];
}

export interface LiveSession {
  id: string;
  repo: string;
  prNumber: number;
  owner: string;
  status: 'starting' | 'open' | 'finishing' | 'closed';
  baseSha: string | null;
  headRef: string | null;
  files: LiveFile[];
  requests: number;
  costUsd: number;
  agentMs: number;
  startedAt: string;
  activeAt: string;
}

const EVERY_MS = 4_000;
export const liveKey = (id: string) => ['live', id];
export const liveFilesKey = (id: string) => ['live-files', id];

// The routes also answer refusal()'s plain Response, which the client can't type.
const raw = <T>(p: Promise<unknown>) => p as Promise<T>;

export function useLive(id: string | undefined) {
  return useQuery({
    queryKey: liveKey(id ?? ''),
    queryFn: () => raw<{ session: LiveSession; requests: LiveRequest[] }>(ok(client.api.live[':id'].$get({ param: { id: id! } }))),
    enabled: Boolean(id),
    refetchInterval: EVERY_MS,
  });
}

export function useLiveFiles(id: string | undefined, shown: boolean) {
  return useQuery({
    queryKey: liveFilesKey(id ?? ''),
    queryFn: () => raw<{ base: string | null; files: LiveFile[] }>(ok(client.api.live[':id'].files.$get({ param: { id: id! } }))),
    enabled: Boolean(id) && shown,
    refetchInterval: shown ? EVERY_MS : false,
  });
}

// Where the preview is entered through the session: as its owner, or to watch.
export const enterUrl = (id: string) => `/api/live/${encodeURIComponent(id)}/enter`;

// Opens a session on the item's PR's preview, in a new tab: opened right
// away (a browser allows it only on the click), and sent to the preview
// once the session is open. Throws why it couldn't.
export async function startLive(item: string): Promise<void> {
  const tab = window.open('about:blank', '_blank');
  try {
    const { session } = await raw<{ session: { id: string } }>(ok(client.api.live.$post({ json: { item } })));
    if (tab) tab.location.href = enterUrl(session.id);
  } catch (error) {
    tab?.close();
    throw error;
  }
}

export function useLiveActions(id: string | undefined) {
  const qc = useQueryClient();
  const after = () => {
    if (!id) return;
    void qc.invalidateQueries({ queryKey: liveKey(id) });
    void qc.invalidateQueries({ queryKey: liveFilesKey(id) });
  };

  return {
    // Its owner, or an administrator, closes it: its changes stay as they are.
    close: async () => {
      await ok(client.api.live[':id'].close.$post({ param: { id: id! } }));
      after();
    },
  };
}

// What a closed session kept on its branch apart: applied to the PR, or thrown away.
export async function decideKept(id: string, action: 'apply' | 'discard', message = ''): Promise<void> {
  await ok(client.api.live[':id'].kept[':action{apply|discard}'].$post({ param: { id, action }, json: action === 'apply' ? { message } : {} }));
}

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

export function useLiveFiles(id: string | undefined, shown: boolean) {
  return useQuery({
    queryKey: liveFilesKey(id ?? ''),
    queryFn: () => raw<{ base: string | null; files: LiveFile[] }>(ok(client.api.live[':id'].files.$get({ param: { id: id! } }))),
    enabled: Boolean(id) && shown,
    refetchInterval: shown ? EVERY_MS : false,
  });
}

// Where the preview is entered through its chat: to ask for changes, or to watch.
export const enterUrl = (id: string) => `/api/live/${encodeURIComponent(id)}/enter`;

// What a closed session kept on its branch apart: applied to the PR, or thrown away.
export async function decideKept(id: string, action: 'apply' | 'discard', message = ''): Promise<void> {
  await ok(client.api.live[':id'].kept[':action{apply|discard}'].$post({ param: { id, action }, json: action === 'apply' ? { message } : {} }));
}

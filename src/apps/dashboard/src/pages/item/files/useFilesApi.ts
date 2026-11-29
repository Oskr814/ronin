import { useQueryClient } from '@tanstack/react-query';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';
import { filesKey, type FilesRead } from './model.js';

// The writes of Archivos to the PR (POST /files/actions), done as whoever is
// logged in; a 401 sends them to log in again.
export function useFilesApi(key: string) {
  const shell = useShell();
  const qc = useQueryClient();
  const action = (body: Record<string, unknown>) =>
    ok(client.api.items[':id'].files.actions.$post({ param: itemParam(key), json: body })) as Promise<{ url?: string }>;
  const failed = (e: unknown) => {
    if (e instanceof ApiError && e.status === 401) {
      shell.unauthorized(e.message);
      return true;
    }
    return false;
  };

  // What's shown at once of a write to the PR (#368), and undone if GitHub
  // says no: the files as read, changed as the write will leave them.
  const optimistic = async <T>(change: (read: FilesRead) => FilesRead, run: () => Promise<T>): Promise<T> => {
    const before = qc.getQueryData<FilesRead>(filesKey(key));
    // A read under way would bring them back as they were.
    await qc.cancelQueries({ queryKey: filesKey(key) });
    if (before) qc.setQueryData(filesKey(key), change(before));
    try {
      return await run();
    } catch (e) {
      if (before) qc.setQueryData(filesKey(key), before);
      throw e;
    }
  };

  return { action, failed, optimistic };
}

export type FilesApi = ReturnType<typeof useFilesApi>;

export const withThreads = (read: FilesRead, threads: (all: FilesRead['data']['threads']) => FilesRead['data']['threads']): FilesRead => ({
  ...read,
  data: { ...read.data, threads: threads(read.data.threads) },
});

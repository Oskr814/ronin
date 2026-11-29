import { useQueryClient } from '@tanstack/react-query';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { clickTimer } from '@apps/dashboard/src/lib/click-timing.js';
import { filesKey, rereadFiles, type FilesRead } from './model.js';
import { withThreads, type FilesApi } from './useFilesApi.js';

interface Args {
  key: string;
  read: FilesRead | undefined;
  api: FilesApi;
  busy: string[];
  setBusy(b: string[]): void;
  fold: Record<string, boolean>;
  setFold(f: Record<string, boolean>): void;
}

// What's done on a thread or a file at once (#368): resolved or reopened, a
// pending comment taken out, "Viewed"; each undone if GitHub says no.
export function useThreadActions({ key, read, api, busy, setBusy, fold, setFold }: Args) {
  const shell = useShell();
  const qc = useQueryClient();
  const { action, failed, optimistic } = api;
  const withBusy = async (id: string, run: () => Promise<void>) => {
    setBusy([...busy, id]);
    try {
      await run();
    } finally {
      setBusy(busy.filter((x) => x !== id));
    }
  };

  // "Viewed" shows at once and is undone if GitHub says no.
  const setViewed = async (path: string, on: boolean) => {
    if (!read) return;
    const mark = (yes: boolean) =>
      qc.setQueryData<FilesRead>(
        filesKey(key),
        (old) => old && { ...old, viewed: yes ? [...old.viewed.filter((p) => p !== path), path] : old.viewed.filter((p) => p !== path) },
      );
    mark(on);
    const { [path]: _, ...rest } = fold;
    setFold(rest);
    try {
      await action({ action: 'viewed', path, viewed: on });
    } catch (e) {
      if (failed(e)) return;
      mark(!on);
      shell.toast(`No se pudo marcar como visto: ${(e as Error).message}`);
    }
  };

  // Resolved or reopened at once (#368), undone if GitHub says no.
  const resolve = (threadId: string, resolved: boolean) =>
    withBusy(threadId, async () => {
      const shown = clickTimer('archivos');
      try {
        await optimistic(
          (r) => withThreads(r, (all) => all.map((t) => (t.id === threadId ? { ...t, isResolved: resolved } : t))),
          () => action({ action: 'resolve', threadId, resolved }),
        );
        shell.toast(resolved ? 'Conversación resuelta.' : 'Conversación reabierta.');
        shown(rereadFiles(qc, shell, key));
      } catch (e) {
        if (!failed(e)) shell.toast(`No se pudo: ${(e as Error).message}`);
      }
    });
  // Out of the review at once, back if GitHub says no.
  const deletePending = (nodeId: string) =>
    withBusy(nodeId, async () => {
      const drop = (r: FilesRead): FilesRead =>
        r.review
          ? {
              ...r,
              review: {
                ...r.review,
                threads: r.review.threads.map((t) => ({ ...t, comments: t.comments.filter((x) => x.nodeId !== nodeId) })).filter((t) => t.comments.length > 0),
              },
            }
          : r;
      try {
        await optimistic(drop, () => action({ action: 'pending-delete', commentId: nodeId }));
        shell.toast('Borrado de tu revisión.');
        void rereadFiles(qc, shell, key);
      } catch (e) {
        if (!failed(e)) shell.toast(`No se pudo: ${(e as Error).message}`);
      }
    });

  return { setViewed, resolve, deletePending };
}

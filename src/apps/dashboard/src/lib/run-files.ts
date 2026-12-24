import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { queryClient } from '@apps/dashboard/src/shell/state/store.js';

// What an item's run going on has changed so far (#1345), as its page reads
// it: every few seconds while it goes, and only what changed.

export interface RunFile {
  path: string;
  status: 'added' | 'modified' | 'removed';
  additions: number;
  deletions: number;
  patch: string;
  loose: boolean;
}

type Run = { runId: string; taskType: string };

export interface RunFilesRead {
  run: Run | null;
  // The last one that went, once none does: its files stay as they were.
  ended: Run | null;
  version: string;
  commits: number;
  files: RunFile[];
  // What the last change brought, and the files it left without any.
  recent: string[];
  undone: string[];
  // When its checkout was looked at.
  at: number;
}

interface Answer {
  run?: Run | null;
  version?: string;
  commits?: number;
  agoMs?: number;
  files?: RunFile[] | null;
}

export const RUN_FILES_EVERY_MS = 4_000;
export const runFilesKey = (id: string) => ['run-files', id];
export const runFilesOf = (id: string) => queryClient.getQueryData<RunFilesRead>(runFilesKey(id));
export const hasRunFiles = (read: RunFilesRead | null | undefined) => Boolean(read?.run ?? read?.ended);

const NONE: RunFilesRead = { run: null, ended: null, version: '', commits: 0, files: [], recent: [], undone: [], at: 0 };

export function nextRead(before: RunFilesRead | undefined, answer: Answer, now = Date.now()): RunFilesRead {
  const old = before ?? NONE;
  if (!answer.run) return { ...old, run: null, ended: old.run ?? old.ended };

  const same = { ...old, run: answer.run, ended: null, commits: answer.commits ?? 0, at: now - (answer.agoMs ?? 0) };
  if (!answer.files) return same;

  const was = new Map(old.files.map((f) => [f.path, f]));
  const files = answer.files;
  const paths = new Set(files.map((f) => f.path));

  return {
    ...same,
    version: answer.version ?? '',
    files,
    recent: old.version ? files.filter((f) => was.get(f.path)?.patch !== f.patch).map((f) => f.path) : [],
    undone: [...new Set([...old.undone, ...was.keys()])].filter((path) => !paths.has(path)),
  };
}

export const runFilesQuery = (id: string) => ({
  queryKey: runFilesKey(id),
  queryFn: async () => {
    const before = runFilesOf(id);
    const query = before?.run && before.version ? { seen: before.version } : {};
    try {
      const answer = (await ok(client.api.items[':id']['run-files'].$get({ param: { id: encodeURIComponent(id) }, query }))) as Answer;

      return nextRead(before, answer);
    } catch (e) {
      // An item without a page of its own: nothing to show.
      if (e instanceof ApiError && e.status === 404) return nextRead(before, {});
      throw e;
    }
  },
});

import { useSyncExternalStore } from 'react';
import { specOwnFiles } from '@apps/dashboard/src/lib/item.js';
import { runsOf, type ItemPage } from '../model.js';
import { useArrived } from './heads.js';

// Whether Archivos shows what the item's run going on has changed so far
// (#1345), or what it always does: its pull request's, its spec's.

// `ended`: it isn't going any more, and what it did isn't on the pull
// request yet; `done`: it is, and whoever was watching sees it there.
export type RunPhase = 'live' | 'ended' | 'cancelled' | 'done';

interface Watched {
  choice?: 'pr' | 'run';
  // Someone watched it here: the pull request's head then (null: it had none).
  since?: { pr: boolean; head: string | null };
  // It ended and that's on the pull request: another run starts over.
  settled?: boolean;
}

const watched = new Map<string, Watched>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const put = (id: string, next: Watched | null) => {
  if (next) watched.set(id, next);
  else watched.delete(id);
  for (const fn of listeners) fn();
};

export const chooseRun = (id: string, choice: 'pr' | 'run') => put(id, { ...watched.get(id), choice });

// The run's files are on the page: from which head of the pull request.
export function watchRun(id: string, pr: boolean, head: string | null): void {
  const last = watched.get(id);
  const known = last?.settled ? undefined : last;
  if (known?.since && (known.since.head || !head || !known.since.pr)) return;

  put(id, { ...known, since: { pr: known?.since?.pr ?? pr, head } });
}

export const settleRun = (id: string) => put(id, { ...watched.get(id), settled: true });

// Out of Archivos: next time it starts over.
export function forgetRun(id: string): void {
  if (watched.has(id)) put(id, null);
}

export interface RunSource {
  phase: RunPhase | null;
  // Archivos shows the run's files, not the others.
  shown: boolean;
  // There's something else to show in Archivos.
  others: boolean;
}

export function useRunSource(v: ItemPage): RunSource {
  const id = v.item.id;
  const mine = useSyncExternalStore(subscribe, () => watched.get(id));
  const arrived = useArrived(id);
  const d = v.detail?.data;
  const spec = specOwnFiles(v.item, d) || Boolean(!d?.pr && v.item.spec);
  const others = spec || Boolean(d?.pr);
  const read = v.runFiles;
  const none = { phase: null, shown: false, others };
  if (read?.run) {
    const shown = mine?.choice ? mine.choice === 'run' : !others || read.files.length > 0;

    return { phase: 'live', shown, others };
  }
  if (!read?.ended) return none;

  const since = mine?.since;
  const head = v.files.data?.headSha ?? null;
  const moved = since?.pr ? arrived !== null || Boolean(since.head && head && head !== since.head) : Boolean(d?.pr);
  if (since && !spec && moved) return { phase: 'done', shown: false, others };
  // Nobody was watching it here, and there's something else to see.
  if (!since && others) return none;
  if (runsOf(v).find((run) => run.runId === read.ended!.runId)?.state === 'cancelled') return others ? none : { phase: 'cancelled', shown: true, others };

  return { phase: 'ended', shown: mine?.choice !== 'pr' || !others, others };
}

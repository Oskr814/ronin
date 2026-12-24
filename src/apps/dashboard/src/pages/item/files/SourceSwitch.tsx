import { useSyncExternalStore } from 'react';
import { useWords, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { chooseRun } from './run-source.js';

// Where Archivos' files come from, when there's more than one place: the
// pull request (or the spec), a live edit session on its preview (#752) and
// the run going on (#1345).

type Source = 'pr' | 'live';

// Which one each item shows: the session's, until the person picks.
const chosen = new Map<string, Source>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export function useFilesSource(item: SnapshotItem): Source | null {
  const live = item.preview?.live;
  const source = useSyncExternalStore(subscribe, () => chosen.get(item.id) ?? null);
  // The chat over the preview on the companion (#898, part 6b) leaves no
  // pending files of its own: its changes are commits, in the PR's Archivos.
  if (!live || live.files === 0) return null;
  return source ?? 'live';
}

function choose(item: string, source: Source): void {
  chosen.set(item, source);
  for (const fn of listeners) fn();
}

export interface RunOption {
  count: number;
  going: boolean;
  shown: boolean;
}

export function SourceSwitch({ item, prCount, run, spec = false }: { item: SnapshotItem; prCount: number | null; run?: RunOption | null; spec?: boolean }) {
  const source = useFilesSource(item);
  const w = useWords()(item.repo);
  const live = item.preview?.live;
  if (!run && (!live || !source)) return null;

  const pick = (to: Source) => {
    choose(item.id, to);
    if (run) chooseRun(item.id, 'pr');
  };
  const session = Boolean(live && source);

  return (
    <span className="seg lv-src" role="group" aria-label="Qué cambios">
      <button aria-pressed={!run?.shown && source !== 'live'} onClick={() => pick('pr')}>
        {spec ? 'Spec' : capital(w.change.one)}
        {prCount !== null ? ` · ${prCount}` : ''}
      </button>
      {session && (
        <button aria-pressed={!run?.shown && source === 'live'} onClick={() => pick('live')}>
          <Dot cls="warn" />
          Sesión en vivo · {live!.files}
        </button>
      )}
      {run && (
        <button aria-pressed={run.shown} onClick={() => chooseRun(item.id, 'run')}>
          <Dot cls="warn" />
          {run.going ? 'Corrida en marcha' : 'Corrida'} · {run.count}
        </button>
      )}
    </span>
  );
}

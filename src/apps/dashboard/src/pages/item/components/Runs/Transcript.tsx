import { useLayoutEffect, useRef } from 'react';
import { type ItemView, showRun, showRuns } from '@apps/dashboard/src/shell/hooks.js';
import { hhmm, isMobile } from '@apps/dashboard/src/lib/format.js';
import { duration, Ending, RUN_STATE, RunDot, Since, Skeleton, Steps, typeName } from '@apps/dashboard/src/lib/runs.js';
import { entryRun, runEntries, runsOf, runNames } from '@apps/dashboard/src/pages/item/model.js';
import type { Action } from '@apps/dashboard/src/pages/item/model.js';
import { CancelRun } from './CancelRun.js';
import { RunFilesLink } from './RunFilesLink.js';
import { SHOWN } from './model.js';
import { runModelText } from '@apps/dashboard/src/lib/levels.js';

// One run's transcript, with the item's runs to pick another (a group's
// steps under its pill). Whoever was reading further up stays there,
// whoever was at the bottom of a run still going follows it.
export function Transcript({ v, cancel, pick }: { v: ItemView; cancel?: Action; pick?: (action: Action) => void }) {
  const { item } = v;
  const runs = runsOf(v);
  const tx = useRef<HTMLDivElement>(null);
  const shownRun = useRef<string | null>(null);
  const atBottom = useRef(true);
  const loaded = runs.length && v.run?.runId === runs[Math.min(v.runIdx, runs.length - 1)].runId ? v.run : null;
  useLayoutEffect(() => {
    const el = tx.current;
    if (!el || isMobile()) return;
    if (shownRun.current !== loaded?.runId || atBottom.current) el.scrollTop = el.scrollHeight;
    shownRun.current = loaded?.runId ?? null;
  });
  const back =
    item.kind !== 'other' ? (
      <button className="pill back-ficha" onClick={() => showRun(item.id, 0, 'ficha')}>
        ← Ficha
      </button>
    ) : null;
  if (runs.length === 0) {
    return (
      <>
        {back && <div className="runs">{back}</div>}
        <div className="tx">
          {v.runs === null ? (
            <Skeleton kind="tx" />
          ) : (
            <div className="empty">
              <b>Sin corridas de agentes en los últimos 14 días</b>
            </div>
          )}
        </div>
      </>
    );
  }
  const index = Math.min(v.runIdx, runs.length - 1);
  // A group open with its steps below: the step spins, not the group too (#519).
  const pill = (i: number, label: string, pressed: boolean, run = runs[i], still = false) => (
    <button key={i} className="pill" aria-pressed={pressed} onClick={() => showRun(item.id, i, 'tx')}>
      <RunDot state={run.state} still={still} />
      {label}
      <span className="m">
        {run.state === 'running' ? 'en curso' : `${hhmm(run.startedAt)}${run.durationMs !== undefined ? `, ${duration(run.durationMs)}` : ''}`}
      </span>
    </button>
  );
  const entries = runEntries(runs);
  const open = entries.find((entry) => entry.idx.includes(index))!;
  // The last few, and the one open if it's older.
  const shown = entries.slice(0, SHOWN);
  if (!shown.includes(open)) shown.push(open);
  return (
    <>
      <div className="runs">
        {back}
        {entries.length > SHOWN && (
          <button className="pill" onClick={() => showRuns(item.id)}>
            Todas las corridas<span className="m">{entries.length}</span>
          </button>
        )}
        <span className="lbl">Corridas</span>
        {shown.map((entry) =>
          pill(entry.idx[0], runNames.entryName(item, runs, entry), entry === open, entryRun(runs, entry), entry === open && open.idx.length > 1),
        )}
      </div>
      {open.idx.length > 1 && (
        <div className="runs steps">
          <span className="lbl">Pasos</span>
          {[...open.idx].reverse().map((i) => pill(i, typeName(runs[i].taskType), i === index))}
        </div>
      )}
      {!loaded ? (
        <div className="tx">
          <Skeleton kind="tx" label="Cargando la corrida…" />
        </div>
      ) : (
        <>
          <div
            className="tx"
            id="tx"
            ref={tx}
            onScroll={(e) => {
              const el = e.currentTarget;
              atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 30;
            }}
          >
            <Steps lines={loaded.lines} />
            <Ending summary={loaded.summary} />
          </div>
          <div className="foot">
            {loaded.summary.state === 'running' ? (
              <>
                <span className="w">● Trabajando</span>
                <Since at={loaded.summary.startedAt} />
                <RunFilesLink v={v} runId={loaded.runId} />
                <CancelRun runId={loaded.runId} cancel={cancel} pick={pick} />
              </>
            ) : (
              <span>{RUN_STATE[loaded.summary.state]?.[2] ?? loaded.summary.state}</span>
            )}
            <span>{runNames.title(loaded.summary)}</span>
            <span className="r">{[runModelText(loaded.summary), loaded.summary.account, loaded.summary.worktree].filter(Boolean).join('  ')}</span>
          </div>
        </>
      )}
    </>
  );
}

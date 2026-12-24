import type { ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { duration, runSlice, runTitle } from '@apps/dashboard/src/lib/runs.js';
import { runsOf } from '@apps/dashboard/src/pages/item/model.js';
import { runModelText } from '@apps/dashboard/src/lib/levels.js';
import type { Action } from '@apps/dashboard/src/pages/item/model.js';
import { CancelRun } from './CancelRun.js';
import { RunFilesLink } from './RunFilesLink.js';
import { totalsOf } from './model.js';

// At the top of the Corridas tab: the run shown (the latest, unless another
// was opened) with what it ran on and how long it took, and what the item's add
// up to.
export function RunSummary({ v, cancel, pick }: { v: ItemView; cancel?: Action; pick?: (action: Action) => void }) {
  const runs = runsOf(v);
  if (!runs.length) return null;
  const index = Math.min(v.runIdx, runs.length - 1);
  const run = runs[index];

  return (
    <>
      <h3>{run.state === 'running' ? 'Corriendo ahora' : index === 0 ? 'Última corrida' : 'Corrida elegida'}</h3>
      <dl className="kv">
        <dt>Tarea</dt>
        <dd>
          {runTitle(run)}
          {runSlice(run)}
        </dd>
        {run.model ? (
          <>
            <dt>Modelo</dt>
            <dd>{runModelText(run)}</dd>
          </>
        ) : null}
        <dt>Cuenta</dt>
        <dd>{run.account}</dd>
        <dt>Empezó</dt>
        <dd>{new Date(run.startedAt).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' })}</dd>
        {run.durationMs !== undefined ? (
          <>
            <dt>Duró</dt>
            <dd>{duration(run.durationMs)}</dd>
          </>
        ) : null}
        {run.state === 'cancelled' && run.error ? (
          <>
            <dt>Cancelada</dt>
            <dd>{run.error}</dd>
          </>
        ) : null}
        <dt>Worktree</dt>
        <dd className="mono">{run.worktree}</dd>
      </dl>
      {run.state === 'running' && (
        <div className="run-acts">
          <RunFilesLink v={v} runId={run.runId} />
          <CancelRun runId={run.runId} cancel={cancel} pick={pick} />
        </div>
      )}
      <h3>Últimos 14 días</h3>
      <p className="htot">{totalsOf(runs)}</p>
    </>
  );
}

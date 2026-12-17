import type { ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { duration, money, runTitle } from '@apps/dashboard/src/lib/runs.js';
import { runsOf } from '@apps/dashboard/src/pages/item/model.js';
import { totalsOf } from './model.js';

// At the top of the Corridas tab: the run shown (the latest, unless another
// was opened) with what it ran on and what it cost, and what the item's add
// up to.
export function RunSummary({ v }: { v: ItemView }) {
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
          {run.sliceIndex !== undefined ? `, slice ${run.sliceIndex + 1}` : ''}
        </dd>
        {run.model ? (
          <>
            <dt>Modelo</dt>
            <dd>
              {run.model}
              {run.effort ? `, ${run.effort}` : ''}
            </dd>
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
        {run.costUsd !== undefined ? (
          <>
            <dt>Costo</dt>
            <dd>{money(run.costUsd)}</dd>
          </>
        ) : null}
        <dt>Worktree</dt>
        <dd className="mono">{run.worktree}</dd>
      </dl>
      <h3>Últimos 14 días</h3>
      <p className="htot">{totalsOf(runs)}</p>
    </>
  );
}

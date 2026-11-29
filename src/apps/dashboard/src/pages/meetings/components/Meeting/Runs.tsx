import type { Run } from '@apps/dashboard/src/api.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { RunCard, Skeleton, Transcript, typeName } from '@apps/dashboard/src/lib/runs.js';
import type { Detail } from '@apps/dashboard/src/pages/meetings/model.js';

export function Runs({
  d,
  open,
  view,
  error,
  onRun,
  onClose,
}: {
  d: Detail;
  open: string | null;
  view: Run | undefined;
  error: string | null;
  onRun: (runId: string) => void;
  onClose: () => void;
}) {
  if (!d.runs.length) return <p className="note">Sin corridas en los últimos 14 días.</p>;
  const list = d.runs.map((run) => (
    <div key={run.runId} className={`pd-runrow ${open === run.runId ? 'cur' : ''}`}>
      <span className="tm">{when(run.startedAt)}</span>
      <RunCard run={run} onOpen={onRun} />
    </div>
  ));
  if (!open) return <>{list}</>;
  const summary = view?.summary.runId === open ? view.summary : null;
  return (
    <>
      <div className="pd-runview">
        <div className="pd-runbar">
          <b>{typeName(summary?.taskType ?? '')}</b>
          <span className="m">{summary ? when(summary.startedAt) : ''}</span>
          <button className="btn-s" onClick={onClose}>
            Cerrar
          </button>
        </div>
        {summary ? <Transcript run={view!} /> : error ? <div className="empty">{error}</div> : <Skeleton kind="tx" label="Cargando la corrida…" />}
      </div>
      {list}
    </>
  );
}

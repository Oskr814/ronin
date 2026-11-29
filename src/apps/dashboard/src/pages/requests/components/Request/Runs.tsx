import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Ending, RunCard, Skeleton, Steps, typeName } from '@apps/dashboard/src/lib/runs.js';
import { EVERY_MS, type Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { useActions } from './actions.js';

// Its runs, and the one open with its transcript, read again while it goes.
export function Runs({ d, open, close }: { d: Detail; open: string | null; close: () => void }) {
  const shell = useShell();
  const actions = useActions();
  const query = useQuery({
    queryKey: ['run', open],
    queryFn: () => ok(client.api.runs[':runId'].$get({ param: { runId: open! } })),
    enabled: Boolean(open),
    refetchInterval: (q) => (q.state.data && q.state.data.summary.state !== 'running' ? false : EVERY_MS),
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);
  if (!d.runs.length) return <p className="note">Sin corridas en los últimos 14 días.</p>;
  const list = d.runs.map((run) => (
    <div key={run.runId} className={`pd-runrow ${open === run.runId ? 'cur' : ''}`}>
      <span className="tm">{when(run.startedAt)}</span>
      <RunCard run={run} onOpen={actions.run} />
    </div>
  ));
  if (!open) return <>{list}</>;
  const data = query.data;
  return (
    <>
      <div className="pd-runview">
        <div className="pd-runbar">
          <b>{typeName(data?.summary.taskType ?? '')}</b>
          <span className="m">{data ? when(data.summary.startedAt) : ''}</span>
          <button className="btn-s" onClick={close}>
            Cerrar
          </button>
        </div>
        {data ? (
          <div className="tx pd-tx">
            <Steps lines={data.lines} />
            <Ending summary={data.summary} />
          </div>
        ) : query.error ? (
          <div className="empty">{query.error.message}</div>
        ) : (
          <Skeleton kind="tx" label="Cargando la corrida…" />
        )}
      </div>
      {list}
    </>
  );
}

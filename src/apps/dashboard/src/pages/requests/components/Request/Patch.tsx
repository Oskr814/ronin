import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { Diff, diffStat } from './Diff.js';

// A prototype's diff, or a reproduction's (#137): read when asked, and kept.
export function Patch({ n, of, round }: { n: number; of: 'prototype' | 'reproduction'; round: number }) {
  const shell = useShell();
  const [asked, setAsked] = useViewState(`request.patch:${n}:${of}:${round}`, false);
  const query = useQuery({
    queryKey: ['request-patch', n, of, round],
    queryFn: () =>
      ok(client.api.requests[':n'][':of{prototype|reproduction}'][':round'].$get({ param: { n: String(n), of, round: String(round) } })).then((r) => r.patch),
    enabled: asked,
    staleTime: Infinity,
  });
  useEffect(() => {
    if (query.error instanceof ApiError && query.error.status === 401) shell.unauthorized(query.error.message);
  }, [query.error, shell]);
  if (query.data !== undefined)
    return (
      <>
        <div className="m">{diffStat(query.data)}</div>
        <Diff patch={query.data} />
      </>
    );
  const ask = () => (asked ? void query.refetch() : setAsked(true));
  return (
    <button className="btn-s" onClick={ask}>
      {query.isFetching ? 'Cargando…' : query.error ? 'No se pudo leer: reintentar' : 'Ver el diff'}
    </button>
  );
}

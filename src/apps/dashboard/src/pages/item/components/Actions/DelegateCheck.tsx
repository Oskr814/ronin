import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { client, ok, type ItemDetail } from '@apps/dashboard/src/api.js';
import { reread } from '@apps/dashboard/src/shell/hooks.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';

// Delegar reads the issue again in its tracker as its dialog opens (#1146):
// one closed or already delegated isn't; what else changed is said, and the
// person goes on or not. Without an answer from the tracker, it isn't delegated.

interface Seen {
  state: string;
  assignee?: string | null;
}

interface Check {
  stop: string | null;
  changed: string[];
  now: { state: string; assignee: string | null };
}

export function seenOf(detail: ItemDetail | null | undefined): Seen | undefined {
  const shown = detail?.work ?? detail?.issue;

  return shown?.stateName ? { state: shown.stateName, ...(shown.assignee !== undefined ? { assignee: shown.assignee } : {}) } : undefined;
}

export function useDelegateCheck(on: boolean, item: string, detail: ItemDetail | null | undefined) {
  // As the page showed it when it was asked for: it may read again behind.
  const [seen] = useState(() => seenOf(detail));
  const check = useQuery({
    queryKey: ['delegate-check', item, seen],
    // A refusal makes the client's type of the answer {}: it's written here.
    queryFn: () => ok(client.api.items[':id']['delegate-check'].$post({ param: itemParam(item), json: seen ? { seen } : {} })) as Promise<Check>,
    enabled: on,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const stale = Boolean(check.data?.stop || check.data?.changed.length);
  useEffect(() => {
    if (stale) void reread(item);
  }, [stale, item]);

  return { check, ready: !on || (check.isSuccess && !check.isFetching && !check.data.stop), seen: on ? check.data?.now : undefined };
}

export function DelegateCheck({ check, tracker }: { check: ReturnType<typeof useDelegateCheck>['check']; tracker: string }) {
  if (check.isFetching) return <p className="help">Comprobando en {tracker} que siga igual…</p>;
  if (check.error)
    return (
      <div className="field">
        <p className="bad" role="alert">
          No se pudo comprobar: {check.error.message}{' '}
          <button className="btn-s" onClick={() => void check.refetch()}>
            Volver a intentar
          </button>
        </p>
      </div>
    );
  if (check.data?.stop)
    return (
      <div className="field">
        <p className="bad" role="alert">{`${check.data.stop}: no se puede delegar.`}</p>
      </div>
    );
  if (!check.data?.changed.length) return null;

  return (
    <div className="sum" role="status">
      <div className="sumh">Cambió en {tracker}</div>
      <ul>
        {check.data.changed.map((what) => (
          <li key={what}>
            <span className="t">{what}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

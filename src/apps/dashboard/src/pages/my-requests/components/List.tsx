import { ago, useNow } from '@ui/time.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { MiniSteps } from '@apps/dashboard/src/pages/requests/components/Steps.js';
import type { Row } from '../api.js';
import { FILTERS, inFilter, stageOf, statusOf, type Filter } from '../model.js';

const EMPTY: Record<Filter, string> = {
  pend: 'No hay pedidos pendientes.',
  mine: 'Nada espera por ti.',
  cerrados: 'Todavía no hay pedidos cerrados.',
  todos: 'Todavía no hay pedidos.',
};

function State({ r }: { r: Row }) {
  const [cls, label] = r.replyToTeam ? ['warn', 'El equipo te escribió'] : statusOf(r.status);

  return <span className={`chip ${cls}`}>{label}</span>;
}

// Their requests (#1467), a row each, which opens it: what waits for them
// and what's still going first, by the filters.
export function List({ rows, open }: { rows: Row[]; open: (n: number) => void }) {
  const [filter, setFilter] = useViewState<Filter>('my-requests.filter', 'pend');
  const now = useNow();
  const shown = rows.filter((r) => inFilter(filter, r));

  return (
    <div className="today pd">
      <h1>Mis pedidos</h1>
      <div className="pd-filters">
        {FILTERS.map(([id, label]) => (
          <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label}
            <span className="c">{rows.filter((r) => inFilter(id, r)).length}</span>
          </button>
        ))}
      </div>
      {shown.length ? (
        <table className="padm-t pd-t">
          <thead>
            <tr>
              <th></th>
              <th>Pedido</th>
              <th className="hide-m">Estado</th>
              <th className="hide-m hide-n">Último movimiento</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr
                key={r.number}
                className={r.prioritized ? 'prio' : undefined}
                tabIndex={0}
                onClick={() => open(r.number)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') open(r.number);
                }}
              >
                <td className="pn">P-{r.number}</td>
                <td>
                  <span className="tt">{r.title}</span>
                  {r.prioritized && <span className="pd-tag prio">Prioritario</span>}
                  {r.kind === 'error' && <span className="pd-tag">Reporte de error</span>}
                  <small>{r.appName}</small>
                  <MiniSteps {...stageOf(r)} />
                  <span className="only-m pd-st">
                    <State r={r} />
                  </span>
                </td>
                <td className="hide-m">
                  <State r={r} />
                </td>
                <td className="hide-m hide-n m">{ago(r.updatedAt, now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="m">{EMPTY[filter]}</p>
      )}
    </div>
  );
}

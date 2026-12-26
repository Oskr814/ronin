import { ago, useNow } from '@ui/time.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { MiniSteps } from '@apps/dashboard/src/pages/requests/components/Steps.js';
import { Search } from '@apps/dashboard/src/pages/requests/components/Requests/Search.js';
import type { Row } from '../api.js';
import { FILTERS, inFilter, matches, stageOf, statusOf, type Filter } from '../model.js';

const EMPTY: Record<Filter, string> = {
  pend: 'No hay pedidos pendientes.',
  mine: 'Nada espera por ti.',
  cerrados: 'Todavía no hay pedidos cerrados.',
  todos: 'Todavía no hay pedidos.',
};

function State({ r }: { r: Row }) {
  const [cls, label] = r.replyToTeam ? ['warn', 'El equipo te escribió'] : statusOf(r.status, r.stopped);

  return <span className={`chip ${cls}`}>{label}</span>;
}

// Their requests (#1467), a row each, which opens it: what waits for them
// and what's still going first, by the filters.
export function List({ rows, open }: { rows: Row[]; open: (n: number) => void }) {
  const [filter, setFilter] = useViewState<Filter>('my-requests.filter', 'pend');
  const [q, setQ] = useViewState('my-requests.q', '');
  const now = useNow();
  const found = q.trim() ? rows.filter((r) => matches(q, r)) : rows;
  const shown = found.filter((r) => inFilter(filter, r));

  return (
    <div className="today pd">
      <h1>Mis pedidos</h1>
      {rows.length > 0 && <Search q={q} change={setQ} placeholder="Buscar un pedido (número, título o aplicación)" />}
      <div className="pd-filters">
        {FILTERS.map(([id, label]) => (
          <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {label}
            <span className="c">{found.filter((r) => inFilter(id, r)).length}</span>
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
        <Nothing q={q.trim()} elsewhere={filter === 'todos' ? 0 : found.length} filter={filter} clear={() => setQ('')} all={() => setFilter('todos')} />
      )}
    </div>
  );
}

// Why there's none, with the way out when it's the search.
function Nothing({ q, elsewhere, filter, clear, all }: { q: string; elsewhere: number; filter: Filter; clear: () => void; all: () => void }) {
  if (!q) return <p className="m">{EMPTY[filter]}</p>;

  return elsewhere ? (
    <p className="m">
      Ninguno coincide aquí. Hay {elsewhere} en{' '}
      <button className="link" onClick={all}>
        Todos
      </button>
      .
    </p>
  ) : (
    <p className="m">
      Ningún pedido coincide con «{q}».{' '}
      <button className="link" onClick={clear}>
        Borrar la búsqueda
      </button>
    </p>
  );
}

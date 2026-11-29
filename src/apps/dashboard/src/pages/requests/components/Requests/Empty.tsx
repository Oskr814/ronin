import type { Row } from '@apps/dashboard/src/pages/requests/model.js';
import type { Filter } from './Filters.js';

// Why the list shows nothing, with the way out when there is one.
export function Empty({
  loaded,
  list,
  q,
  filter,
  groups,
  setQ,
  pick,
}: {
  loaded: Row[];
  list: Row[];
  q: string;
  filter: Filter;
  groups: Record<Filter, Row[]>;
  setQ: (q: string) => void;
  pick: (filter: Filter) => void;
}) {
  return (
    <p className="note">
      {!loaded.length ? (
        'Todavía nadie pidió nada por el portal.'
      ) : !list.length ? (
        <>
          Ningún pedido coincide con «{q.trim()}».{' '}
          <button className="link" onClick={() => setQ('')}>
            Borrar la búsqueda
          </button>
        </>
      ) : filter === 'pend' && q.trim() && groups.todos.length ? (
        <>
          Ningún pedido pendiente coincide. Hay {groups.todos.length} en{' '}
          <button className="link" onClick={() => pick('todos')}>
            Todos
          </button>
          .
        </>
      ) : filter === 'pend' ? (
        <>
          Nada pendiente: todos los pedidos están cerrados. Los anteriores están en{' '}
          <button className="link" onClick={() => pick('todos')}>
            Todos
          </button>
          .
        </>
      ) : (
        'Ningún pedido aquí.'
      )}
    </p>
  );
}

import type { Row } from '@apps/dashboard/src/pages/requests/model.js';

// Pendientes first and by default (#158): the closed ones, in Cerrados or
// Todos. Null, a separator between the groups.
const FILTERS: Array<[Filter, string] | null> = [
  ['pend', 'Pendientes'],
  null,
  ['prio', 'Prioritarios'],
  ['person', 'Esperan a la persona'],
  ['ronin', 'ronin trabajando'],
  ['team', 'Esperan al equipo'],
  null,
  ['cerrados', 'Cerrados'],
  ['todos', 'Todos'],
];
export type Filter = 'pend' | 'prio' | 'person' | 'ronin' | 'team' | 'cerrados' | 'todos';

export function Filters({ filter, groups, pick }: { filter: Filter; groups: Record<Filter, Row[]>; pick: (filter: Filter) => void }) {
  return (
    <div className="pd-filters">
      {FILTERS.map((f, i) =>
        f ? (
          <button key={f[0]} className={f[0]} aria-pressed={filter === f[0]} onClick={() => pick(f[0])}>
            {f[1]}
            <span className="c">{groups[f[0]].length}</span>
          </button>
        ) : (
          <span key={i} className="sep" />
        ),
      )}
    </div>
  );
}

import type { StateMap, TrackerStatus, WorkStateKey } from '@apps/dashboard/src/pages/settings/states-model.js';

// What the Estados section says of each row (#1022): where each issue type
// ends up for a state of ronin's, as the adapters move it
// (contract/states.ts): the first status of the row its workflow has; in
// review without one, in progress's; discarded without one, done's.

export const RONIN_STATES: Array<{ id: WorkStateKey; name: string; help: string }> = [
  { id: 'new', name: 'Nuevo', help: 'Llegó y nadie lo tomó.' },
  { id: 'ready', name: 'Listo', help: 'Delegado a ronin, en espera.' },
  { id: 'in_progress', name: 'En curso', help: 'ronin trabaja en él.' },
  { id: 'in_review', name: 'En revisión', help: 'Su cambio espera la review.' },
  { id: 'done', name: 'Hecho', help: 'Su cambio se mergeó.' },
  { id: 'discarded', name: 'Descartado', help: 'Se cerró sin hacerlo.' },
];

export type Note = { kind: 'info' | 'warn'; text: string };

// «a», «a y b», «a, b y c».
export const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} y ${names.at(-1)}`);

const has = (status: TrackerStatus, type: string) => !status.types || status.types.includes(type);

// The status a work of `type` ends up in for `state`, and whether it got
// there falling back to another row (with the label, for discarded).
function landing(map: StateMap, byId: Map<string, TrackerStatus>, state: WorkStateKey, type: string): { status: TrackerStatus | null; label?: boolean } {
  const own = (map[state] ?? []).map((id) => byId.get(id)).find((s): s is TrackerStatus => Boolean(s && has(s, type)));
  if (own) return { status: own };
  if (state === 'in_review') return landing(map, byId, 'in_progress', type);
  if (state === 'discarded') return { ...landing(map, byId, 'done', type), label: true };

  return { status: null };
}

// `types`: the tracker's issue types (JIRA's), none where it has no types.
// `label`: the one a discarded work carries when it lands in done's, if any.
export function rowNotes(state: WorkStateKey, map: StateMap, statuses: TrackerStatus[], types: string[], label: string | null): Note[] {
  const byId = new Map(statuses.map((s) => [s.id, s]));
  const ids = (map[state] ?? []).filter((id) => byId.has(id));
  const name = RONIN_STATES.find((s) => s.id === state)!.name;

  if (!ids.length) {
    if (state === 'in_review') return [{ kind: 'info', text: 'Sin estado propio: queda en el de En curso.' }];
    if (state === 'discarded')
      return [{ kind: 'info', text: label ? `Sin estado propio: va al de Hecho, con la etiqueta ${label}.` : 'Sin estado propio: va al de Hecho.' }];
    if (state === 'new') return [{ kind: 'info', text: 'Sin estado: ronin no mueve el issue mientras está Nuevo.' }];

    return [{ kind: 'warn', text: `Sin estado: ronin no puede reflejar ${name} y el trabajo se bloquea al llegar ahí.` }];
  }

  // The issue types whose workflow has none of the row's statuses, by where they end up.
  const by = new Map<string, string[]>();
  for (const type of types) {
    if (ids.some((id) => has(byId.get(id)!, type))) continue;

    const to = landing(map, byId, state, type);
    const where = to.status ? `${to.status.name}${to.label && label ? ' (con la etiqueta)' : ''}` : '';
    by.set(where, [...(by.get(where) ?? []), type]);
  }

  return [...by].map(([where, those]) => {
    const many = those.length > 1;
    const who = `${list(those)} no ${many ? 'tienen' : 'tiene'} ${ids.length > 1 ? 'ninguno de estos estados' : `«${byId.get(ids[0]!)!.name}»`}`;

    return where
      ? { kind: 'info', text: `${who}: ${many ? 'quedan' : 'queda'} en «${where}».` }
      : { kind: 'warn', text: `${who}: el trabajo se bloquea al llegar ahí.` };
  });
}

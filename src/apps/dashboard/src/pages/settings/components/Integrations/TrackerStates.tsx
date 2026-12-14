import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ago } from '@ui/time.js';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useSettingsView, useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { Integrations as IntegrationsData } from '@apps/dashboard/src/pages/settings/model.js';
import type { StateMap, TrackerStates as States, TrackerStatus, WorkStateKey } from '@apps/dashboard/src/pages/settings/states-model.js';
import { Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { keyOf, queryOf } from './query.js';
import { list, RONIN_STATES, rowNotes } from './state-notes.js';

// Estados (#1022): which of the tracker's statuses shows each of ronin's
// states, a row of them per state, its destination first. JIRA's project's
// and Linear's team's. Each change saves the whole mapping; Restablecer
// takes it out, and the integration goes back to choosing on its own.

const NAMES = { jira: 'JIRA', linear: 'Linear' } as const;

export function TrackerStates({
  tracker,
  connection,
  states,
  types,
  label,
}: {
  tracker: 'jira' | 'linear';
  connection: string;
  states: States;
  // The tracker's issue types' names (JIRA's), to say which lack a row's statuses.
  types: string[];
  // The label a discarded work carries in done's status, if the tracker puts one.
  label: string | null;
}) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const change = useChange();
  const workspace = useSettingsView().workspace || null;
  const [open, setOpen] = useState<WorkStateKey | null>(null);
  const byId = new Map(states.statuses.map((s) => [s.id, s]));
  const map: StateMap = Object.fromEntries(RONIN_STATES.map((r) => [r.id, ((states.map ?? states.suggested)[r.id] ?? []).filter((id) => byId.has(id))]));
  const api = client.api.settings.integrations[tracker].states;
  const nameOf = (state: WorkStateKey) => RONIN_STATES.find((r) => r.id === state)!.name;

  const save = (next: StateMap | null, done: string) =>
    change(async () => {
      const data = (await ok(api.$post({ ...queryOf(workspace), json: { connection, states: next } }))) as unknown as IntegrationsData;
      queryClient.setQueryData(keyOf(workspace), data);
      shell.toast(done);
    });
  const edit = (state: WorkStateKey, ids: string[], done: string) => {
    setOpen(null);
    void save({ ...map, [state]: ids }, done);
  };
  const reread = () =>
    change(async () => {
      const data = (await ok(api.read.$post({ ...queryOf(workspace), json: { connection } }))) as unknown as IntegrationsData;
      queryClient.setQueryData(keyOf(workspace), data);
      const count = data[tracker]?.states?.statuses.length ?? 0;
      shell.toast(`Listo: ${count} estados leídos de ${NAMES[tracker]}.`);
    });
  const reset = () => {
    if (!confirm(`¿Volver a los estados que ronin elige por las categorías de ${NAMES[tracker]}?`)) return;

    void save(null, `Listo: los estados son los que ronin elige por las categorías de ${NAMES[tracker]}.`);
  };

  const used = new Set(Object.values(map).flat());
  const unused = states.statuses.filter((s) => !used.has(s.id));

  return (
    <Sec
      title="Estados"
      lead={`A qué estados de ${NAMES[tracker]} lleva ronin un issue cuando cambia el estado de su trabajo. Si ya está en uno de los de su fila, no lo mueve; si no, lo pasa al destino o, si su flujo no llega ahí, al primero de la fila al que llegue. Un estado de ${NAMES[tracker]} puede estar en varias filas.`}
    >
      <div className="ts-bar">
        <span>
          {states.statuses.length} estados, leídos {ago(states.readAt)}.{states.map ? null : ' Los elige ronin por su categoría.'}
          <span className="ts-legend">
            <span>
              <i className="ts-dot new" />
              Por hacer
            </span>
            <span>
              <i className="ts-dot indeterminate" />
              En curso
            </span>
            <span>
              <i className="ts-dot done" />
              Hecho
            </span>
          </span>
        </span>
        <span className="acts">
          <button className="btn-s" data-statesread onClick={() => void reread()}>
            Volver a leer
          </button>
          <button className="btn-s" data-statesreset disabled={!states.map} onClick={reset}>
            Restablecer
          </button>
        </span>
      </div>
      <table className="aj-tbl ts-tbl">
        <thead>
          <tr>
            <th>Estado de ronin</th>
            <th>Estados de {NAMES[tracker]} (el primero es el destino)</th>
          </tr>
        </thead>
        <tbody>
          {RONIN_STATES.map((r) => {
            const ids = map[r.id] ?? [];

            return (
              <tr key={r.id} data-staterow={r.id}>
                <td>
                  <b>{r.name}</b>
                  <small>{r.help}</small>
                </td>
                <td>
                  <div className="ts-chips">
                    {ids.map((id, i) => (
                      <Chip
                        key={id}
                        status={byId.get(id)!}
                        dest={i === 0}
                        many={ids.length > 1}
                        onDest={() =>
                          i > 0 && edit(r.id, [id, ...ids.filter((x) => x !== id)], `Guardado: ronin lleva a ${byId.get(id)!.name} lo que pasa a ${r.name}.`)
                        }
                        onRemove={() =>
                          edit(
                            r.id,
                            ids.filter((x) => x !== id),
                            `Guardado: ${byId.get(id)!.name} ya no cuenta como ${r.name}.`,
                          )
                        }
                      />
                    ))}
                    <Add
                      open={open === r.id}
                      onToggle={() => setOpen(open === r.id ? null : r.id)}
                      onClose={() => setOpen(null)}
                      statuses={states.statuses}
                      taken={ids}
                      types={types}
                      onPick={(s) => edit(r.id, [...ids, s.id], `Guardado: ${s.name} cuenta como ${nameOf(r.id)}.`)}
                    />
                  </div>
                  {rowNotes(r.id, map, states.statuses, types, label).map((n) => (
                    <div key={n.text} className={`ts-${n.kind}`}>
                      {n.text}
                    </div>
                  ))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {unused.length ? (
        <div className="ts-free">
          Sin estado de ronin: ronin nunca mueve un issue a estos, y si una persona lo deja en uno, ronin lo saca de ahí cuando cambia su estado.
          <div className="ts-chips">
            {unused.map((s) => (
              <span key={s.id} className="ts-chip">
                <i className={`ts-dot ${s.category}`} />
                {s.name}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </Sec>
  );
}

function Chip({ status, dest, many, onDest, onRemove }: { status: TrackerStatus; dest: boolean; many: boolean; onDest: () => void; onRemove: () => void }) {
  return (
    <span className={dest ? 'ts-chip dest' : 'ts-chip'} title={status.types ? `Lo usan: ${list(status.types)}` : undefined}>
      <i className={`ts-dot ${status.category}`} />
      <button className="mk" title={dest ? 'Destino: ronin mueve el issue aquí' : 'Hacer destino'} onClick={onDest}>
        {status.name}
      </button>
      {dest && many ? <span className="tag">destino</span> : null}
      <button className="x" aria-label={`Quitar ${status.name}`} onClick={onRemove}>
        ×
      </button>
    </span>
  );
}

// «+ Agregar» and its list of the tracker's statuses, with the types that have each.
function Add({
  open,
  onToggle,
  onClose,
  statuses,
  taken,
  types,
  onPick,
}: {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  statuses: TrackerStatus[];
  taken: string[];
  types: string[];
  onPick: (status: TrackerStatus) => void;
}) {
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;

    const away = (event: MouseEvent) => !box.current?.contains(event.target as Node) && onClose();
    const esc = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);

    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open, onClose]);

  return (
    <span className="ts-rel" ref={box}>
      <button className="ts-add" aria-expanded={open} onClick={onToggle}>
        + Agregar
      </button>
      {open ? (
        <div className="ts-pop" role="menu">
          {statuses.map((s) => (
            <button key={s.id} role="menuitem" disabled={taken.includes(s.id)} onClick={() => onPick(s)}>
              <i className={`ts-dot ${s.category}`} />
              {s.name}
              {s.types && types.length ? <small>{s.types.length >= types.length ? 'todos los tipos' : list(s.types)}</small> : null}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
}

import { useState } from 'react';
import { newRow, usePreviewVars, type VarsDraft } from '@apps/dashboard/src/lib/preview-vars.js';
import { ValueField } from './ValueField.js';

// The variables of a preview (#1162), in the dialog that brings it up and
// in its panel: the ones it has, by name, to replace or remove, and new
// ones. A value is written here and never read back.

const SUGGESTED = 6;

export const VARS_HELP =
  'Las recibe solo la aplicación de esta preview. Los valores no se vuelven a mostrar y se borran al bajarla. No conviene poner valores de producción ni secretos que se usen en otro lado: el código de la rama los puede leer. Si se usa uno, hay que rotarlo después. Lo que se usa al compilar (NEXT_PUBLIC_*, VITE_*) puede llegar al navegador.';

export function VarsEditor({ item, draft, onChange, disabled }: { item: string; draft: VarsDraft; onChange: (draft: VarsDraft) => void; disabled: boolean }) {
  const { data, error } = usePreviewVars(item);
  const [all, setAll] = useState(false);
  const writing = new Set(draft.rows.map((row) => row.name.trim()));
  const given = data?.vars ?? [];
  const suggested = (data?.suggested ?? []).filter((name) => !writing.has(name));
  const shown = all ? suggested : suggested.slice(0, SUGGESTED);

  const add = (name?: string) => onChange({ ...draft, rows: [...draft.rows, newRow(name)] });
  const edit = (key: number, patch: { name?: string; value?: string }) =>
    onChange({ ...draft, rows: draft.rows.map((row) => (row.key === key ? { ...row, ...patch } : row)) });
  const drop = (key: number) => onChange({ ...draft, rows: draft.rows.filter((row) => row.key !== key) });
  const toggle = (name: string) =>
    onChange({ ...draft, remove: draft.remove.includes(name) ? draft.remove.filter((n) => n !== name) : [...draft.remove, name] });

  return (
    <div className="vars-ed">
      {error && <p className="bad">No se pudieron leer las variables: {(error as Error).message}</p>}
      <ul className="vars">
        {given
          .filter((v) => !writing.has(v.name))
          .map((v) => {
            const going = draft.remove.includes(v.name);

            return (
              <li key={v.name} className={going ? 'going' : undefined}>
                <span className="mono var-name">{v.name}</span>
                <span className="tot">{going ? 'Se quita al guardar' : `Definida por ${v.by}`}</span>
                {!going && (
                  <button type="button" className="link" disabled={disabled} onClick={() => add(v.name)}>
                    Reemplazar
                  </button>
                )}
                <button type="button" className="link" disabled={disabled} onClick={() => toggle(v.name)}>
                  {going ? 'Deshacer' : 'Quitar'}
                </button>
              </li>
            );
          })}
        {draft.rows.map((row) => (
          <li key={row.key}>
            <input
              type="text"
              className="mono var-name"
              aria-label="Nombre de la variable"
              placeholder="NOMBRE"
              autoComplete="off"
              spellCheck={false}
              maxLength={100}
              disabled={disabled}
              value={row.name}
              onChange={(e) => edit(row.key, { name: e.target.value })}
            />
            <ValueField label={`Valor de ${row.name || 'la variable'}`} value={row.value} disabled={disabled} onChange={(value) => edit(row.key, { value })} />
            <button type="button" className="link" disabled={disabled} onClick={() => drop(row.key)}>
              Descartar
            </button>
          </li>
        ))}
      </ul>
      <div className="vars-add">
        <button type="button" className="btn-s" disabled={disabled} onClick={() => add()}>
          Agregar variable
        </button>
        {shown.length > 0 && <span className="tot">En .env.example:</span>}
        {shown.map((name) => (
          <button key={name} type="button" className="link mono" disabled={disabled} onClick={() => add(name)}>
            {name}
          </button>
        ))}
        {suggested.length > shown.length && (
          <button type="button" className="link" onClick={() => setAll(true)}>
            y {suggested.length - shown.length} más
          </button>
        )}
      </div>
      <p className="tot vars-help">{VARS_HELP}</p>
    </div>
  );
}

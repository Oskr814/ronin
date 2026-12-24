import { useState } from 'react';

const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8];

// Step 1 of adding a runner: its name and how many agents it runs at once.
export function AddRunner({ onAdd, onCancel }: { onAdd: (name: string, slots: number) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [slots, setSlots] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onAdd(name.trim(), slots);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="aj-row">
      <form
        className="wide conn-form"
        data-runnerform
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <span className="conn-step">Paso 1 de 2 · Datos</span>
        <label>
          Nombre
          <input className="aj-in" maxLength={40} placeholder="taller" value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Turnos
          <select className="aj-in" value={slots} disabled={busy} onChange={(e) => setSlots(Number(e.target.value))}>
            {SLOTS.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          <small>Cuántos agentes van a poder correr a la vez en esa máquina.</small>
        </label>
        {error ? <div className="conn-err">{error}</div> : null}
        <div className="acts">
          <button className="btn-s primary" disabled={busy || !name.trim()}>
            Continuar
          </button>
          <button type="button" className="btn-s" disabled={busy} onClick={onCancel}>
            Cancelar
          </button>
        </div>
      </form>
    </div>
  );
}

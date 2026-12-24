import { Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Central } from './query.js';

const USES: Record<Central, string> = {
  any: 'Como a cualquier runner',
  busy: 'Solo si los demás están ocupados',
  never: 'Nunca',
};

// How much of what a runner can do the central node still does. `alone`:
// without another machine, all of it.
export function CentralNode({ use, alone, onChange }: { use: Central; alone: boolean; onChange: (use: Central) => void }) {
  const why = alone
    ? 'Sin otros runners, corre todo aquí.'
    : use === 'never'
      ? 'Si ningún runner puede tomar un trabajo, espera. Los chats y las previews siguen en el nodo central.'
      : 'Los chats y las previews siguen en el nodo central.';

  return (
    <Sec title="Nodo central">
      <Row
        label="Correr trabajos aquí"
        desc={why}
        ctl={
          <select
            className="aj-in"
            aria-label="Uso del nodo central"
            disabled={alone}
            value={alone ? 'any' : use}
            onChange={(e) => onChange(e.target.value as Central)}
          >
            {Object.entries(USES).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        }
      />
    </Sec>
  );
}

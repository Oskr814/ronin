import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { AgentModels } from '@apps/dashboard/src/pages/settings/model.js';
import { Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import type { LevelMap } from '@apps/dashboard/src/lib/levels.js';
import { TourTip } from '@apps/dashboard/src/pages/settings/components/Tour/TourTip.js';
import { GatewayModels } from './GatewayModels.js';
import { useGatewayPick } from './useGatewayPick.js';

// Paso 2 de 3 of a new gateway (#1353): which of its models are used. None
// marked at first; the ones picked before, when coming back from the levels.
export function NewGatewayModels({
  slug,
  id,
  name,
  list,
  levels,
  onDone,
}: {
  slug: string;
  id: string;
  name: string;
  list: AgentModels;
  levels: LevelMap;
  onDone: () => void;
}) {
  const shell = useShell();
  const { picked, pick, save, busy, error } = useGatewayPick(slug, id);
  const now = picked ?? new Set(list.chosen ?? []);
  const next = async (values: ReadonlySet<string>) => {
    if (!(await save(values))) return;
    shell.toast(`Guardado: ${values.size} de ${list.models.length} modelos.`);
    onDone();
  };

  return (
    <>
      <TourTip step="agent" title="Elige los modelos">
        Son los que se ofrecen al delegar.
      </TourTip>
      <Sec title={`Paso 2 de 3 · Modelos de ${name}`}>
        <div className="aj-row">
          <div className="wide">
            <GatewayModels
              list={list}
              levels={levels}
              exceptions={[]}
              picked={now}
              onPick={pick}
              error={error}
              head={<p className="help">El gateway tiene {list.models.length} modelos. Marca los que se usan: se pueden cambiar después.</p>}
              actions={
                <>
                  <button type="button" className="btn-s primary" disabled={busy || !now.size} onClick={() => void next(now)} data-gwnext>
                    Seguir con los niveles
                  </button>
                  <button type="button" className="btn-s" disabled={busy} onClick={() => void next(new Set(list.models.map((m) => m.value)))} data-gwall>
                    Usar todos
                  </button>
                </>
              }
            />
          </div>
        </div>
      </Sec>
    </>
  );
}

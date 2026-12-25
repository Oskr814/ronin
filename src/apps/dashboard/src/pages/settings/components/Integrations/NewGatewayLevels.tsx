import { useState } from 'react';
import { Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { AccountLevels } from '../Models/AccountLevels.js';
import { useAgentModels } from '../Models/useAgentModels.js';
import { LevelsTip } from './LevelsTip.js';
import { NewGatewayModels } from './NewGatewayModels.js';

// Pasos 2 y 3 de 3 of a new gateway (#1302): which of its models are used
// (#1353), then which one each level is.

// The gateway whose levels are being chosen: kept out of the page, which
// re-reads its data (and is drawn again) each time a level is saved.
export function usePendingGateway(slug: string, integration: string): [string | null, (id: string | null) => void] {
  const key = `ronin:gateway-levels:${slug}:${integration}`;
  const [id, setId] = useState<string | null>(() => sessionStorage.getItem(key));
  const set = (next: string | null) => {
    if (next) sessionStorage.setItem(key, next);
    else sessionStorage.removeItem(key);
    setId(next);
  };

  return [id, set];
}

export function NewGatewayLevels({
  slug,
  id,
  integration,
  account,
  name,
  levels,
  onSaved,
  onDone,
}: {
  slug: string;
  id: string;
  integration: string;
  account: string;
  name: string;
  levels: Parameters<typeof AccountLevels>[0]['levels'];
  onSaved: () => Promise<unknown>;
  onDone: () => void;
}) {
  const list = useAgentModels(integration, account);
  const [back, setBack] = useState(false);
  const missing = (['fast', 'balanced', 'advanced'] as const).filter((l) => !levels[l]);
  if (!list) return null;
  if (back || !list.chosen) return <NewGatewayModels slug={slug} id={id} name={name} list={list} levels={levels} onDone={() => setBack(false)} />;

  const n = list.chosen.length;

  return (
    <>
      <LevelsTip />
      <Sec title={`Paso 3 de 3 · Niveles de ${name}`}>
        <Row
          label={n === 1 ? 'Se ofrece el modelo elegido' : `Se ofrecen los ${n} modelos elegidos`}
          desc="Elige cuál es cada nivel. Rápido, Equilibrado y Avanzado son obligatorios; Ultra, si queda vacío, es Avanzado."
          ctl={
            <span className="aj-ctl-row">
              <button className={missing.length ? 'btn-s' : 'btn-s primary'} disabled={missing.length > 0} onClick={onDone} data-gwlevelsdone>
                Listo
              </button>
              <button className="btn-s" onClick={() => setBack(true)} data-gwback>
                Volver a los modelos
              </button>
            </span>
          }
        />
      </Sec>
      <AccountLevels integration={integration} account={account} name={name} title="Qué modelo es cada nivel" levels={levels} onSaved={onSaved} />
    </>
  );
}

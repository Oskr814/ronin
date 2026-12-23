import { useState } from 'react';
import { Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { AccountLevels } from '../Models/AccountLevels.js';
import { useAgentModels } from '../Models/useAgentModels.js';
import { providerName } from '../Models/ModelSelect.js';

// Paso 2 de 2 of a new gateway (#1302): its models, and which one each
// level is. The agent's own provider's (Anthropic's with Claude, OpenAI's
// with Codex) as they are, the others marked.

const OWN: Record<string, string> = { claude: 'anthropic', codex: 'openai' };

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
  integration,
  account,
  name,
  levels,
  onSaved,
  onDone,
}: {
  integration: string;
  account: string;
  name: string;
  levels: Parameters<typeof AccountLevels>[0]['levels'];
  onSaved: () => Promise<unknown>;
  onDone: () => void;
}) {
  const models = useAgentModels(integration, account)?.models ?? [];
  const missing = (['fast', 'balanced', 'advanced'] as const).filter((l) => !levels[l]);

  return (
    <>
      <Sec title={`Paso 2 de 2 · Niveles de ${name}`}>
        <Row
          label={`El gateway tiene ${models.length} modelo${models.length === 1 ? '' : 's'}`}
          desc="Elige cuál es cada nivel de ronin. Rápido, Equilibrado y Avanzado son obligatorios; Ultra, si queda vacío, es Avanzado."
          wide={
            <span className="conn-models">
              {models.map((m) => (
                <span key={m.value} className={m.provider && m.provider !== OWN[integration] ? 'other' : ''} title={providerName(m.provider ?? 'other')}>
                  {m.value}
                </span>
              ))}
            </span>
          }
          ctl={
            <button className="btn-s primary" disabled={missing.length > 0} onClick={onDone} data-gwlevelsdone>
              Listo
            </button>
          }
        />
      </Sec>
      <AccountLevels integration={integration} account={account} name={name} title="Qué modelo es cada nivel" levels={levels} onSaved={onSaved} />
    </>
  );
}

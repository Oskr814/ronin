import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { AGENT_NAME, LEVEL_HELP, LEVEL_NAME, LEVELS, type Level, type LevelMap } from '@apps/dashboard/src/lib/levels.js';
import { proposeLevels } from '@apps/dashboard/src/lib/propose-levels.js';
import { EffortSelect, ModelSelect, offeredModels, providerName, staleModels } from './ModelSelect.js';
import { ModelsRow } from './ModelsRow.js';
import { useAgentModels } from './useAgentModels.js';

// The levels of an agent account (#1137): which of its models, and with
// what effort, each of ronin's levels is. The account's, so every workspace
// it works in runs them. Rápido, Equilibrado and Avanzado are required;
// Ultra without a model runs as Avanzado.

// Codex's efforts before its list is read.
const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh'];

const OWN_PROVIDER: Record<string, string> = { claude: 'anthropic', codex: 'openai' };

export function AccountLevels({
  integration,
  account,
  name,
  title,
  levels,
  onSaved,
}: {
  integration: string;
  account: string;
  // The connection's name (#1302), when it has one of its own: a gateway's.
  name?: string;
  // Its own title, for the step of adding a connection.
  title?: string;
  levels: LevelMap;
  onSaved: () => Promise<unknown>;
}) {
  const shell = useShell();
  const change = useChange();
  const queryClient = useQueryClient();
  const list = useAgentModels(integration, account);
  const models = list?.models;
  const offered = offeredModels(list);
  const agent = AGENT_NAME[integration] ?? integration;
  // What its selectors say they are of: the connection's own name, when it has one.
  const label = name ?? agent;
  const missing = LEVELS.filter((l) => l !== 'ultra' && !levels[l]);
  const stale = staleModels(
    models,
    LEVELS.map((l) => levels[l]?.model ?? ''),
  );

  // A gateway's model that another provider serves (#1302): not the one the agent's CLI is made for.
  const own = OWN_PROVIDER[integration];
  const foreign = (value: string | undefined) => {
    const provider = models?.find((m) => m.value === value)?.provider;
    return Boolean(own && provider && provider !== own);
  };

  const post = (level: Level, model: string, effort: string | null) =>
    ok(client.api.settings.models[':integration'][':account'].levels.$post({ param: { integration, account }, json: { level, model, effort } }));
  // The workspace may have everything it needs now.
  const saved = () => Promise.all([onSaved(), queryClient.invalidateQueries({ queryKey: ['settings', 'integrations'] })]);
  // What the names of its models say of the ones without one (#1438).
  const byName = proposeLevels(
    integration,
    (offered ?? []).map((m) => m.value),
  );
  const proposed = missing.flatMap((level) => (byName[level] ? [{ level, model: byName[level] }] : []));
  const takeProposed = () =>
    change(async () => {
      for (const { level, model } of proposed) await post(level, model, null);
      await saved();
      shell.toast(`Guardado: ${proposed.map((p) => LEVEL_NAME[p.level]).join(', ')} de ${label}.`);
    });

  const save = (level: Level, next: { model?: string | null; effort?: string | null }) =>
    change(async () => {
      const now = levels[level];
      const model = next.model === undefined ? now?.model : next.model;
      if (!model) return;
      // Another model may not take the effort chosen: the model's own, then.
      const effort = next.effort === undefined ? (next.model === undefined ? (now?.effort ?? null) : null) : next.effort;
      await post(level, model, effort);
      await saved();
      shell.toast(`Guardado: ${LEVEL_NAME[level]} de ${label} es ${model}${effort ? ` · ${effort}` : ''}.`);
    });

  return (
    <Sec
      title={title ?? `Niveles de ${name ?? `${agent} · ${account}`}`}
      lead={
        missing.length
          ? `Falta elegir el modelo de ${missing.map((l) => LEVEL_NAME[l]).join(', ')}: hasta entonces, esas tareas corren con el tamaño de fábrica.`
          : 'Qué modelo es cada nivel en esta cuenta. Cambiar uno cambia todas las tareas de ese nivel, en cada workspace que la usa.'
      }
    >
      {stale.length ? (
        <div className="int-missing" role="status">
          {stale.join(', ')} ya no {stale.length > 1 ? 'están' : 'está'} en la cuenta, según {agent}: las tareas de su nivel esperan hasta que elijas otro
          modelo. Las demás siguen.
        </div>
      ) : null}
      {proposed.length ? (
        <Row
          label="Propuesta, por el nombre de cada modelo"
          desc={`${proposed.map((p) => `${LEVEL_NAME[p.level]}: ${p.model}`).join('. ')}. Se puede cambiar después.`}
          ctl={
            <button className="btn-s primary" data-ajpropose onClick={() => void takeProposed()}>
              Usar la propuesta
            </button>
          }
        />
      ) : null}
      {LEVELS.map((level) => {
        const now = levels[level];
        const name = `de ${LEVEL_NAME[level]} con ${label}`;
        return (
          <Row
            key={level}
            label={LEVEL_NAME[level]}
            desc={
              <>
                {LEVEL_HELP[level]}
                {foreign(now?.model) ? (
                  <span className="conn-hint">
                    No es un modelo de {providerName(own!)}: con {integration === 'codex' ? 'Codex' : 'Claude'}, las herramientas pueden fallar.
                  </span>
                ) : null}
              </>
            }
            ctl={
              <span className="aj-ctl-pair">
                <ModelSelect
                  models={offered}
                  fallback={integration === 'codex' ? [] : undefined}
                  value={now?.model ?? ''}
                  empty={level === 'ultra' ? 'Como Avanzado' : 'Elegir un modelo'}
                  label={`Modelo ${name}`}
                  onChange={(model) => void save(level, { model })}
                  data-ajlevel={`${integration}.${level}.model`}
                  data-ajlevelof={`${account}.${level}`}
                />
                <EffortSelect
                  models={models}
                  fallback={integration === 'codex' ? CODEX_EFFORTS : undefined}
                  model={now?.model ?? ''}
                  value={now?.effort ?? ''}
                  empty="El del modelo"
                  label={`Esfuerzo ${name}`}
                  onChange={(effort) => void save(level, { effort })}
                  data-ajlevel={`${integration}.${level}.effort`}
                />
              </span>
            }
          />
        );
      })}
      <ModelsRow
        integration={integration}
        account={account}
        agent={agent}
        list={list}
        // A gateway of Codex has no Uso ahora to read them with.
        button={integration !== 'codex' || name !== undefined}
        none={
          integration === 'codex' && name === undefined
            ? 'Todavía no se leyeron: se leen al iniciar sesión y con Actualizar, en Uso ahora.'
            : 'Todavía no se leyeron: se ofrecen opus, sonnet y haiku.'
        }
      />
    </Sec>
  );
}

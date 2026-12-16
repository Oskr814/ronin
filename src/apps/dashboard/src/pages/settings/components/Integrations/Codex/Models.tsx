import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import type { WorkspaceRow } from '@apps/dashboard/src/pages/settings/model.js';
import { TIER_HELP, TIER_NAME } from '@apps/dashboard/src/pages/settings/tiers.js';
import { EffortSelect, ModelSelect, modelLabel } from '@apps/dashboard/src/pages/settings/components/Models/ModelSelect.js';
import { ModelsRow, StaleModels } from '@apps/dashboard/src/pages/settings/components/Models/ModelsRow.js';
import { useAgentModels } from '@apps/dashboard/src/pages/settings/components/Models/useAgentModels.js';

// Modelo en el workspace, with Codex (#1019): each level's model and effort,
// of the ones the account has, as Codex says them (model/list, read with
// Actualizar in Uso ahora). They're the workspace's with Codex, apart from
// Claude's: each run on Codex goes with its level's, as codex names it.

// Codex's efforts before its list is read.
const EFFORTS = ['low', 'medium', 'high', 'xhigh'];

type Levels = NonNullable<WorkspaceRow['agent']>;
type Change = Omit<Levels, 'codex' | 'tiers'> & { tiers?: Partial<Record<'fast' | 'normal', { model?: string | null; effort?: string | null }>> };

// `effort`: what the deep level runs with when none is chosen (ronin's, as with Claude).
export function CodexModels({ w, account, effort }: { w: WorkspaceRow; account: string; effort: string }) {
  const change = useChange();
  const queryClient = useQueryClient();
  const list = useAgentModels('codex', account);
  const models = list?.models;
  const def = models?.find((m) => m.default);
  const small = models?.find((m) => m.value === list?.small);
  const levels = w.agent?.codex;

  const save = (json: { model?: string | null; effort?: string | null } & Pick<Change, 'tiers'>) =>
    change(async () => {
      const next = await ok(client.api.settings.workspaces[':slug'].agent.$post({ param: { slug: w.slug }, json: { agent: 'codex', ...json } }));
      queryClient.setQueryData(['settings', 'workspaces'], next);
    });

  return (
    <>
      <StaleModels list={list} values={[levels?.model ?? '', levels?.tiers?.normal?.model ?? '', levels?.tiers?.fast?.model ?? '']} agent="Codex" />
      <Sec
        title={`Modelo en ${w.name}`}
        lead="Los modelos que la cuenta tiene, según Codex. Cada tarea corre con el de su nivel. Vacío: el que Codex trae para el profundo y, si la cuenta tiene uno, su modelo chico (mini) para el normal y el rápido."
      >
        <ModelsRow
          integration="codex"
          account={account}
          agent="Codex"
          list={list}
          button={false}
          none="Todavía no se leyeron: se leen al iniciar sesión y con Actualizar, en Uso ahora."
        />
        {(['deep', 'normal', 'fast'] as const).map((tier) => {
          const now = tier === 'deep' ? levels : levels?.tiers?.[tier];
          const name = `del nivel ${TIER_NAME[tier].toLowerCase()} en ${w.name}`;
          const set = (key: 'model' | 'effort') => (value: string | null) =>
            void save(tier === 'deep' ? { [key]: value } : { tiers: { [tier]: { [key]: value } } });
          // What runs when none is chosen: Codex's default for the deep level, its small one for the others.
          const fallback = tier === 'deep' ? def : small;
          const model = now?.model || (fallback?.value ?? '');
          return (
            <Row
              key={tier}
              label={TIER_NAME[tier]}
              desc={TIER_HELP[tier]}
              ctl={
                <span className="aj-ctl-pair">
                  <ModelSelect
                    models={models}
                    fallback={[]}
                    value={now?.model ?? ''}
                    empty={fallback ? `Por defecto (${modelLabel(fallback)})` : tier === 'deep' ? 'Por defecto' : 'El de cada tarea'}
                    label={`Modelo ${name}`}
                    onChange={set('model')}
                    data-intcodexmodel={tier === 'deep' ? 'model' : `${tier}.model`}
                  />
                  <EffortSelect
                    models={models}
                    fallback={EFFORTS}
                    model={model}
                    value={now?.effort ?? ''}
                    empty={tier === 'deep' ? `Por defecto (${effort})` : 'El de cada tarea'}
                    label={`Esfuerzo ${name}`}
                    onChange={set('effort')}
                    data-intcodexmodel={tier === 'deep' ? 'effort' : `${tier}.effort`}
                  />
                </span>
              }
            />
          );
        })}
      </Sec>
    </>
  );
}

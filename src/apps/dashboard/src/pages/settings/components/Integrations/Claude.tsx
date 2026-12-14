import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { AccountCards, plansLead } from '@apps/dashboard/src/pages/settings/Accounts.js';
import type { Page } from '@apps/dashboard/src/pages/settings/model.js';
import { onCommit, Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Data } from '@apps/dashboard/src/pages/settings/Settings.js';
import { TIER_HELP, TIER_NAME } from '@apps/dashboard/src/pages/settings/tiers.js';
import { AgentModels } from '@apps/dashboard/src/pages/settings/Values.js';
import { EffortSelect, ModelSelect, modelName } from '../Models/ModelSelect.js';
import { ModelsRow, StaleModels } from '../Models/ModelsRow.js';
import { useAgentModels } from '../Models/useAgentModels.js';
import { DefaultAgent } from './DefaultAgent.js';
import { Missing } from './Missing.js';
import { keyOf, queryOf } from './query.js';

// The workspace's Claude: which accounts run its tasks (each one's token is
// the installation's, shared by every workspace that uses it), and the models.
export function Claude({ d, data, slug }: { d: Page; data: Data; slug: string }) {
  const shell = useShell();
  const change = useChange();
  const queryClient = useQueryClient();
  const w = data.workspaces?.workspaces.find((x) => x.slug === slug);
  // Its account is its token (#713): the one that runs its tasks.
  // Its Claude accounts only: a Codex one (#921) isn't this page's.
  const claude = w?.agents.filter((a) => a.integration === 'claude') ?? [];
  const mine = claude.find((a) => a.default) ?? claude[0];
  const card = data.accounts?.cuentas.find((c) => c.account === mine?.account);
  const connected = Boolean(mine && card?.tokenSet);
  // The page reads three answers; written one by one, it's drawn in between
  // with half of them (an account without token, an empty field). So all
  // three come first and go in at once.
  const after = async (next: unknown) => {
    const workspace = slug || null;
    const [integrations, accounts] = await Promise.all([
      ok(client.api.settings.integrations.$get(queryOf(workspace))),
      ok(client.api.settings.accounts.$get()),
    ]);
    queryClient.setQueryData(['settings', 'workspaces'], next);
    queryClient.setQueryData(keyOf(workspace), integrations);
    queryClient.setQueryData(['settings', 'accounts'], accounts);
  };
  const connect = (el: HTMLInputElement) =>
    change(async () => {
      const token = el.value.trim();
      if (!token) return;
      el.disabled = true;
      await after(await ok(client.api.settings.workspaces[':slug'].claude.$post({ param: { slug }, json: { token } })));
      el.value = '';
      shell.toast(`Guardado: ${w?.name ?? 'el workspace'} queda conectado a Claude.`);
    });
  const remove = () =>
    change(async () => {
      if (!confirm(`¿Quitar la cuenta de Claude de ${w?.name ?? 'este workspace'}? ronin no toma trabajo en sus repositorios hasta que conectes otra.`)) return;
      await after(await ok(client.api.settings.workspaces[':slug'].claude.remove.$post({ param: { slug } })));
      shell.toast('Listo: sin cuenta de Claude, ronin no toma trabajo en este workspace.');
    });
  const setAgent = (json: {
    model?: string | null;
    effort?: string | null;
    tiers?: Partial<Record<'fast' | 'normal', { model?: string | null; effort?: string | null }>>;
  }) =>
    change(async () => {
      queryClient.setQueryData(['settings', 'workspaces'], await ok(client.api.settings.workspaces[':slug'].agent.$post({ param: { slug }, json })));
    });
  const { model, effort } = d.agente;
  // The models the account has, as ronin read them last (#1019).
  const list = useAgentModels('claude', mine?.account);
  const tokenInput = (
    <input
      className="aj-in mono"
      type="password"
      autoComplete="off"
      spellCheck={false}
      data-intclaudetoken
      placeholder="sk-ant-oat…"
      aria-label="Token de Claude"
      ref={onCommit((el) => void connect(el))}
    />
  );
  return (
    <>
      <p className="lead">
        La cuenta de Claude que corre las tareas de {w?.name ?? 'este workspace'}, con su token: sácalo con{' '}
        <code>docker compose exec ronin claude setup-token</code> y pégalo aquí. Dura un año y no se vuelve a mostrar.{plansLead(data.accounts)}
      </p>
      {data.integrations ? <Missing x={data.integrations} /> : null}
      <Sec title="Cuenta">
        {connected ? (
          <Row
            label={mine!.name}
            desc={
              <>
                <span className="ok-t">● Conectada</span> · corre las tareas de sus repositorios.
              </>
            }
            ctl={
              <button className="btn-s danger" data-intclauderemove onClick={() => void remove()}>
                Quitar
              </button>
            }
          />
        ) : mine ? (
          <Row
            label={mine.name}
            desc="Sin token: no corre tareas hasta que pegues el suyo."
            ctl={
              <span className="aj-ctl-row">
                {tokenInput}
                <button className="btn-s danger" data-intclauderemove onClick={() => void remove()}>
                  Quitar
                </button>
              </span>
            }
          />
        ) : (
          <Row label="Conectar" desc="Con el token, la cuenta corre las tareas de sus repositorios." ctl={tokenInput} />
        )}
      </Sec>
      <DefaultAgent data={data} slug={slug} />
      {w ? (
        <StaleModels list={list} values={[w.agent?.model ?? '', w.agent?.tiers?.normal?.model ?? '', w.agent?.tiers?.fast?.model ?? '']} agent="Claude" />
      ) : null}
      {w ? (
        <Sec
          title={`Modelo en ${w.name}`}
          lead="Los modelos que la cuenta tiene, según Claude. Cada tarea corre con el de su nivel. Vacío: el que ronin trae, para el profundo y para cada tarea de los otros."
        >
          {mine?.account ? <ModelsRow integration="claude" account={mine.account} agent="Claude" list={list} /> : null}
          {(['deep', 'normal', 'fast'] as const).map((tier) => {
            const now = tier === 'deep' ? w.agent : w.agent?.tiers?.[tier];
            const name = `del nivel ${TIER_NAME[tier].toLowerCase()} en ${w.name}`;
            const data = (key: string) => ({ 'data-ajwsmodel': tier === 'deep' ? key : `${tier}.${key}` });
            const set = (key: 'model' | 'effort') => (value: string | null) =>
              void setAgent(tier === 'deep' ? { [key]: value } : { tiers: { [tier]: { [key]: value } } });
            return (
              <Row
                key={tier}
                label={TIER_NAME[tier]}
                desc={TIER_HELP[tier]}
                ctl={
                  <span className="aj-ctl-pair">
                    <ModelSelect
                      models={list?.models}
                      value={now?.model ?? ''}
                      empty={tier === 'deep' ? `Por defecto (${modelName(list?.models, model)})` : 'El de cada tarea'}
                      label={`Modelo ${name}`}
                      onChange={set('model')}
                      {...data('model')}
                    />
                    <EffortSelect
                      models={list?.models}
                      model={now?.model || (tier === 'deep' ? model : '')}
                      value={now?.effort ?? ''}
                      empty={tier === 'deep' ? `Por defecto (${effort})` : 'El de cada tarea'}
                      label={`Esfuerzo ${name}`}
                      onChange={set('effort')}
                      {...data('effort')}
                    />
                  </span>
                }
              />
            );
          })}
        </Sec>
      ) : null}
      {mine?.account ? <AccountCards d={data.accounts} only={[mine.account]} tokens={false} /> : null}
      <AgentModels d={d} models={list?.models} />
    </>
  );
}

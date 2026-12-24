import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { AgentModels, GatewayState, WorkspaceRow } from '@apps/dashboard/src/pages/settings/model.js';
import { Row, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import { useModelsPage } from '@apps/dashboard/src/pages/settings/WorkspaceModels.js';
import { useAgentModels } from '../Models/useAgentModels.js';
import { GatewayFields, type GatewayDraft } from './GatewayFields.js';
import { GatewayModels } from './GatewayModels.js';
import { modelCount, type Show } from './gateway-models.js';
import { useGatewayPick } from './useGatewayPick.js';
import { MoreActions } from '@apps/dashboard/src/lib/MoreActions.js';

// A workspace's Claude or Codex through a gateway (#1302), in its Conexiones: how it
// is now (asked to the gateway when the page opens), what its key has
// spent when the gateway says, and Volver a probar, Modelos (which ones are
// used, #1353), Editar and Quitar.

type Agent = WorkspaceRow['agents'][number];

export const gatewayKey = (slug: string, id: string) => ['settings', 'gateway', slug, id] as const;

const money = (n: number) => `$${n.toFixed(2)}`;

function Budget({ budget }: { budget: NonNullable<GatewayState['budget']> }) {
  const pct = Math.min(100, Math.round((budget.spent / budget.max) * 100));
  const tone = pct >= 100 ? 'crit' : pct >= 80 ? 'warn' : '';

  return (
    <span className="conn-bud">
      <span className="bar" role="img" aria-label={`${pct} % del presupuesto`}>
        <i className={tone} style={{ width: `${pct}%` }} />
      </span>
      <span>
        {money(budget.spent)} de {money(budget.max)} de la clave
      </span>
    </span>
  );
}

function Status({ agent, state, list }: { agent: Agent; state: GatewayState | undefined; list: AgentModels | null }) {
  const url = state?.baseUrl || agent.baseUrl || '';
  if (!state) return <span className="conn-meta">{url} · Probando la conexión…</span>;

  const spent = state.budget !== null && state.budget.spent >= state.budget.max;
  if (state.state === 'out' && spent)
    return (
      <>
        <span className="conn-crit">● Sin presupuesto</span> · la clave gastó todo su presupuesto. Las tareas que la usan esperan hasta que sube el presupuesto
        en el gateway.
      </>
    );
  if (state.state === 'out')
    return (
      <>
        <span className="conn-crit">● Sin cuota</span> · el gateway rechazó una llamada por su límite. Las tareas que la usan esperan; ronin vuelve a probar
        cada 30 min.
      </>
    );
  if (state.state === 'down')
    return (
      <>
        <span className="conn-crit">● Sin respuesta</span> · {state.error ?? 'el gateway no responde.'} Las tareas que la usan esperan.
      </>
    );

  const low = state.budget !== null && state.budget.spent >= state.budget.max * 0.8;
  const meta = `${url} · ${modelCount(list, state.models)}`;

  return (
    <>
      {low ? <span className="conn-warn">● Queda poco presupuesto</span> : <span className="ok-t">● Conectada</span>} ·{' '}
      <span className="conn-meta">{meta}</span>
      {state.budget ? null : ' · ronin no ve su presupuesto: el límite se nota cuando el gateway rechaza una llamada.'}
    </>
  );
}

// The models that came after the last pick: none is used until someone marks it.
const Fresh = ({ n, onOpen }: { n: number; onOpen: () => void }) => (
  <span className="gwm-fresh">
    {n === 1 ? '1 modelo nuevo sin activar.' : `${n} modelos nuevos sin activar.`}{' '}
    <button type="button" onClick={onOpen} data-gwfresh>
      {n === 1 ? 'Verlo' : 'Verlos'}
    </button>
  </span>
);

export function GatewayRow({
  slug,
  agent,
  after,
  adding = false,
}: {
  slug: string;
  agent: Agent;
  after: (next: unknown) => Promise<void>;
  // Just connected: its models are being picked in its own step (NewGatewayModels.tsx).
  adding?: boolean;
}) {
  const shell = useShell();
  const change = useChange();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const param = { slug, id: agent.id };
  const query = useQuery({
    queryKey: gatewayKey(slug, agent.id),
    queryFn: async () => (await ok(client.api.settings.workspaces[':slug'].gateways[':id'].$get({ param }))) as GatewayState,
    staleTime: 60_000,
  });
  const state = query.data;
  const list = useAgentModels(agent.integration, agent.account);
  const page = useModelsPage(slug).data;
  const { picked, pick, save: savePick, busy: saving, error: pickError } = useGatewayPick(slug, agent.id);
  const [show, setShow] = useState<Show>('all');
  const stuck = state?.state === 'out' || state?.state === 'down';

  const check = () =>
    change(async () => {
      const next = (await ok(client.api.settings.workspaces[':slug'].gateways[':id'].check.$post({ param }))) as GatewayState;
      queryClient.setQueryData(gatewayKey(slug, agent.id), next);
      shell.toast(next.state === 'ok' ? `${agent.name} responde: sus tareas siguen.` : `${agent.name} todavía no se puede usar.`);
    });
  const openModels = (which: Show) => {
    if (!list) return;
    setShow(which);
    pick(new Set(list.chosen ?? list.models.map((m) => m.value)));
  };
  const saveModels = async () => {
    if (!picked || !list || !(await savePick(picked))) return;
    shell.toast(`Guardado: ${agent.name} usa ${picked.size} de ${list.models.length} modelos.`);
    // The list was long: back to the row it's of.
    document.querySelector(`[data-gwpick="${agent.id}"]`)?.closest('.aj-row')?.scrollIntoView?.({ block: 'center' });
  };
  const remove = () =>
    change(async () => {
      if (!confirm(`¿Quitar ${agent.name}? Las tareas que corren con esta conexión pasan al agente por defecto.`)) return;
      await after(await ok(client.api.settings.workspaces[':slug'].gateways[':id'].remove.$post({ param })));
      shell.toast(`Listo: ${agent.name} ya no está en este workspace.`);
    });
  const save = async (draft: GatewayDraft) => {
    setBusy(true);
    setError(null);
    try {
      const json = { name: draft.name, url: draft.url, ...(draft.key ? { key: draft.key } : {}) };
      await after(await ok(client.api.settings.workspaces[':slug'].gateways[':id'].$post({ param, json })));
      await queryClient.invalidateQueries({ queryKey: gatewayKey(slug, agent.id) });
      setEditing(false);
      shell.toast(`Guardado: ${draft.name}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const label = (
    <>
      {agent.name}
      <span className="conn-kind">Gateway</span>
      {agent.default ? <span className="conn-kind def">Por defecto</span> : null}
    </>
  );
  if (editing)
    return (
      <Row
        label={label}
        wide={
          <GatewayFields
            agent={agent.integration}
            initial={{ name: agent.name, url: state?.baseUrl || agent.baseUrl || '', key: '' }}
            editing
            busy={busy}
            error={error}
            onCancel={() => setEditing(false)}
            onSubmit={(draft) => void save(draft)}
          />
        }
        ctl={null}
      />
    );

  const models = Boolean(list?.models.length && !adding);
  const pickModels = () => (picked ? pick(null) : openModels('all'));
  const row = (
    <Row
      label={label}
      desc={
        <>
          <Status agent={agent} state={state} list={list} />
          {list?.fresh?.length ? <Fresh n={list.fresh.length} onOpen={() => openModels('new')} /> : null}
          {state?.budget && state.state !== 'down' ? <Budget budget={state.budget} /> : null}
        </>
      }
      ctl={
        <span className="aj-ctl-row">
          {stuck ? (
            <button className="btn-s primary" data-gwcheck={agent.id} onClick={() => void check()}>
              Volver a probar
            </button>
          ) : models ? (
            <button className="btn-s" data-gwpick={agent.id} aria-expanded={picked !== null} onClick={pickModels}>
              Modelos
            </button>
          ) : null}
          <MoreActions
            name={agent.name}
            items={[
              ...(stuck && models ? [{ id: 'models', label: 'Modelos', help: 'Cuáles se usan.', onPick: pickModels }] : []),
              { id: 'edit', label: 'Editar', help: 'El nombre, la dirección y la key.', onPick: () => setEditing(true) },
              { id: 'remove', label: 'Quitar', danger: true, onPick: () => void remove() },
            ]}
          />
        </span>
      }
    />
  );
  if (!picked || !list || adding) return row;

  return (
    <>
      {row}
      <div className="aj-row">
        <div className="wide">
          <GatewayModels
            key={show}
            list={list}
            levels={page?.agents?.find((a) => a.id === agent.id)?.levels ?? {}}
            exceptions={page?.exceptions ?? []}
            picked={picked}
            onPick={pick}
            start={show}
            error={pickError}
            head={
              <div>
                <b>Modelos de {agent.name}</b>
                <p className="help">
                  El chat, Delegar a ronin y los niveles ofrecen solo los marcados.{list.chosen ? '' : ' Todavía nadie eligió: se usan todos.'}
                </p>
              </div>
            }
            actions={
              <>
                <button type="button" className="btn-s primary" disabled={saving || !picked.size} onClick={() => void saveModels()} data-gwpicksave>
                  Guardar
                </button>
                <button type="button" className="btn-s" disabled={saving} onClick={() => pick(null)}>
                  Cancelar
                </button>
              </>
            }
          />
        </div>
      </div>
    </>
  );
}

import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { AccountCards, PLANS_LEAD } from '@apps/dashboard/src/pages/settings/Accounts.js';
import type { Page } from '@apps/dashboard/src/pages/settings/model.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Data } from '@apps/dashboard/src/pages/settings/Settings.js';
import { DefaultAgent } from './DefaultAgent.js';
import { AccountLevels } from '../Models/AccountLevels.js';
import { useModelsPage } from '@apps/dashboard/src/pages/settings/WorkspaceModels.js';
import { Missing } from './Missing.js';
import { Program } from './Program.js';
import { usePrograms } from '@apps/dashboard/src/lib/programs/query.js';
import { TourTip } from '@apps/dashboard/src/pages/settings/components/Tour/TourTip.js';
import { keyOf, queryOf } from './query.js';
import { TokenField } from '@apps/dashboard/src/pages/settings/TokenField.js';
import { GatewayRow } from './GatewayRow.js';
import { AddConnection } from './AddConnection.js';
import { LevelsTip } from './LevelsTip.js';
import { NewGatewayLevels, usePendingGateway } from './NewGatewayLevels.js';

// The workspace's Claude (#1302): its connections, each one a way to run
// `claude`: the token of a subscription (the installation's, shared by every
// workspace that uses it) or a gateway. Then which one runs its tasks when
// nobody chooses, and the levels of each.
export function Claude({ data, slug }: { d: Page; data: Data; slug: string }) {
  const shell = useShell();
  const snap = useSnapshot();
  const change = useChange();
  const queryClient = useQueryClient();
  const [adding, setAdding] = usePendingGateway(slug, 'claude');
  const w = data.workspaces?.workspaces.find((x) => x.slug === slug);
  // Its Claude connections only: a Codex one (#921) isn't this page's.
  const claude = w?.agents.filter((a) => a.integration === 'claude') ?? [];
  const gateways = claude.filter((a) => a.kind === 'gateway');
  // Its subscription account: its token (#713).
  const mine = claude.find((a) => a.kind !== 'gateway');
  const card = data.accounts?.cuentas.find((c) => c.account === mine?.account);
  const connected = Boolean(mine && card?.tokenSet);
  // Its program (#1381): nothing connects before it's installed.
  const program = usePrograms().of('claude');
  const installed = !program || program.step === 'installed';
  const locked = !installed && !connected && !gateways.length;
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
    await page.refetch();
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
      if (!confirm(`¿Quitar la cuenta de Claude de ${w?.name ?? 'este workspace'}? Las tareas que corren con ella pasan a otra conexión, si hay.`)) return;
      await after(await ok(client.api.settings.workspaces[':slug'].claude.remove.$post({ param: { slug } })));
      shell.toast('Listo: la cuenta de Claude ya no está en este workspace.');
    });
  // The levels of each (#1137), as Agente y modelos shows them.
  const page = useModelsPage(slug);
  const levelsOf = (account: string | null | undefined) => page.data?.agents?.find((a) => a.integration === 'claude' && a.account === account)?.levels;
  const added = adding ? gateways.find((a) => a.id === adding) : undefined;
  const removeButton = (
    <button className="btn-s" data-intclauderemove onClick={() => void remove()}>
      Quitar
    </button>
  );
  const kind = (text: string, def: boolean) => (
    <>
      {text}
      <span className="conn-kind">Suscripción</span>
      {def ? <span className="conn-kind def">Por defecto</span> : null}
    </>
  );

  return (
    <>
      <p className="lead">
        Las conexiones de Claude en {w?.name ?? 'este workspace'}. Cada una corre <code>claude</code> con su credencial: el token de una suscripción o un
        gateway compatible con la API de Anthropic.{snap.metrics ? PLANS_LEAD : null}
      </p>
      {data.integrations ? <Missing x={data.integrations} /> : null}
      <Program kind="claude" />
      {installed && !connected && !gateways.length ? (
        <TourTip step="agent" title="Conecta Claude">
          Con el token de tu suscripción, o con el gateway del equipo.
        </TourTip>
      ) : null}
      <Sec title="Conexiones">
        {locked && mine ? (
          <Row label={kind(mine.name, mine.default)} desc={`Sin token: se conecta después de instalar ${program.name}.`} ctl={removeButton} />
        ) : locked ? (
          <Row label="Sin conexión" desc={`Se conecta después de instalar ${program.name}.`} ctl={null} />
        ) : mine && connected ? (
          <Row
            label={kind(mine.name, mine.default)}
            desc={
              <>
                <span className="ok-t">● Conectada</span> · corre las tareas de sus repositorios.
              </>
            }
            ctl={removeButton}
          />
        ) : mine ? (
          <Row
            label={kind(mine.name, mine.default)}
            desc="Sin token: no corre tareas hasta que pegues el suyo."
            ctl={
              <span className="aj-ctl-row">
                <TokenField label="Token de Claude" placeholder="sk-ant-oat…" data-intclaudetoken onSave={(el) => void connect(el)} />
                {removeButton}
              </span>
            }
          />
        ) : null}
        {gateways.map((a) => (
          <GatewayRow key={a.id} slug={slug} agent={a} after={after} adding={a.id === adding} />
        ))}
        {claude.length || locked ? null : <Row label="Sin conexiones" desc="Sin una conexión de Claude, ninguna tarea corre con Claude." ctl={null} />}
        {installed ? <AddConnection slug={slug} token={!mine} after={after} onAdded={setAdding} start={!claude.length} /> : null}
      </Sec>
      {added?.account ? (
        <NewGatewayLevels
          slug={slug}
          id={added.id}
          integration="claude"
          account={added.account}
          name={added.name}
          levels={levelsOf(added.account) ?? {}}
          onSaved={() => page.refetch()}
          onDone={() => setAdding(null)}
        />
      ) : null}
      <DefaultAgent data={data} slug={slug} />
      {installed && !added && (connected || gateways.length) ? <LevelsTip /> : null}
      {claude
        .filter((a) => a.id !== adding && a.account && levelsOf(a.account))
        .map((a) => (
          <AccountLevels
            key={a.id}
            integration="claude"
            account={a.account!}
            name={a.kind === 'gateway' ? a.name : undefined}
            levels={levelsOf(a.account)!}
            onSaved={() => page.refetch()}
          />
        ))}
      {mine?.account ? <AccountCards d={data.accounts} only={[mine.account]} tokens={false} /> : null}
    </>
  );
}

import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { AccountCards, PLANS_LEAD } from '@apps/dashboard/src/pages/settings/Accounts.js';
import type { Page } from '@apps/dashboard/src/pages/settings/model.js';
import { Row, Sec, useChange } from '@apps/dashboard/src/pages/settings/parts.js';
import type { Data } from '@apps/dashboard/src/pages/settings/Settings.js';
import { DefaultAgent } from './DefaultAgent.js';
import { AccountLevels } from '../Models/AccountLevels.js';
import { useModelsPage } from '@apps/dashboard/src/pages/settings/WorkspaceModels.js';
import { Missing } from './Missing.js';
import { keyOf, queryOf } from './query.js';
import { TokenField } from '@apps/dashboard/src/pages/settings/TokenField.js';

// The workspace's Claude: which accounts run its tasks (each one's token is
// the installation's, shared by every workspace that uses it), and the models.
export function Claude({ data, slug }: { d: Page; data: Data; slug: string }) {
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
  // Its levels (#1137): this account's, as Agente y modelos shows them.
  const page = useModelsPage(slug);
  const levels = page.data?.agents?.find((a) => a.integration === 'claude' && a.account === mine?.account)?.levels;
  const tokenInput = <TokenField label="Token de Claude" placeholder="sk-ant-oat…" data-intclaudetoken onSave={(el) => void connect(el)} />;
  return (
    <>
      <p className="lead">
        La cuenta de Claude que corre las tareas de {w?.name ?? 'este workspace'}, con su token: sácalo con{' '}
        <code>docker compose exec ronin claude setup-token</code> y pégalo aquí. Dura un año y no se vuelve a mostrar.{PLANS_LEAD}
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
      {mine?.account && levels ? <AccountLevels integration="claude" account={mine.account} levels={levels} onSaved={() => page.refetch()} /> : null}
      {mine?.account ? <AccountCards d={data.accounts} only={[mine.account]} tokens={false} /> : null}
    </>
  );
}

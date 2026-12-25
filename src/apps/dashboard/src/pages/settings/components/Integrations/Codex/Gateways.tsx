import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { WorkspaceRow, Workspaces } from '@apps/dashboard/src/pages/settings/model.js';
import { Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { useModelsPage } from '@apps/dashboard/src/pages/settings/WorkspaceModels.js';
import { AccountLevels } from '@apps/dashboard/src/pages/settings/components/Models/AccountLevels.js';
import { GatewayFields } from '../GatewayFields.js';
import { GatewayRow } from '../GatewayRow.js';
import { LevelsTip } from '../LevelsTip.js';
import { NewGatewayLevels, usePendingGateway } from '../NewGatewayLevels.js';

// The workspace's Codex through a gateway (#1302): codex with the
// gateway's URL and key instead of a ChatGPT login. Added like Claude's: it's
// tried first (paso 1), then which of its models are used (paso 2) and its levels (paso 3).
export function CodexGateways({ w }: { w: WorkspaceRow }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const page = useModelsPage(w.slug);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = usePendingGateway(w.slug, 'codex');
  const gateways = w.agents.filter((a) => a.integration === 'codex' && a.kind === 'gateway');
  const levelsOf = (account: string | null) => page.data?.agents?.find((a) => a.integration === 'codex' && a.account === account)?.levels;
  const added = adding ? gateways.find((a) => a.id === adding) : undefined;
  const after = async (next: unknown) => {
    queryClient.setQueryData(['settings', 'workspaces'], next);
    await Promise.all([page.refetch(), queryClient.invalidateQueries({ queryKey: ['settings', 'integrations'] })]);
  };

  return (
    <>
      <Sec title="Gateways">
        {gateways.map((a) => (
          <GatewayRow key={a.id} slug={w.slug} agent={a} after={after} adding={a.id === adding} />
        ))}
        {gateways.length ? null : (
          <Row label="Sin gateways" desc="Codex también puede correr con un gateway: otra conexión de Codex, con su propia clave." ctl={null} />
        )}
        {open ? (
          <div className="aj-row">
            <GatewayFields
              agent="codex"
              initial={{ name: '', url: '', key: '' }}
              busy={busy}
              error={error}
              head={
                <>
                  <span className="conn-step">Paso 1 de 3 · Conexión</span>
                  <b>Nuevo gateway de Codex</b>
                </>
              }
              onCancel={() => {
                setOpen(false);
                setError(null);
              }}
              onSubmit={(draft) => {
                setBusy(true);
                setError(null);
                void ok(client.api.settings.workspaces[':slug'].gateways.$post({ param: { slug: w.slug }, json: { ...draft, agent: 'codex' } }))
                  .then(async (next) => {
                    await after(next);
                    setOpen(false);
                    shell.toast(`Conectado: ${draft.name.trim()}. Falta elegir sus modelos y sus niveles.`);
                    const connected = (next as Workspaces).connected;
                    if (connected) setAdding(connected);
                  })
                  .catch((e: Error) => setError(e.message))
                  .finally(() => setBusy(false));
              }}
            />
          </div>
        ) : (
          <div className="conn-add">
            <button className="btn-s" data-codexgwadd onClick={() => setOpen(true)}>
              Agregar un gateway
            </button>
          </div>
        )}
      </Sec>
      {added?.account ? (
        <NewGatewayLevels
          slug={w.slug}
          id={added.id}
          integration="codex"
          account={added.account}
          name={added.name}
          levels={levelsOf(added.account) ?? {}}
          onSaved={() => page.refetch()}
          onDone={() => setAdding(null)}
        />
      ) : null}
      {gateways.length && !added ? <LevelsTip /> : null}
      {gateways
        .filter((a) => a.id !== adding && a.account && levelsOf(a.account))
        .map((a) => (
          <AccountLevels key={a.id} integration="codex" account={a.account!} name={a.name} levels={levelsOf(a.account)!} onSaved={() => page.refetch()} />
        ))}
    </>
  );
}

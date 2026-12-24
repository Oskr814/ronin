import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { Workspaces } from '@apps/dashboard/src/pages/settings/model.js';
import { TokenField } from '@apps/dashboard/src/pages/settings/TokenField.js';
import { GatewayFields } from './GatewayFields.js';

// Agregar una conexión de Claude (#1302): the token of a subscription, or
// a gateway. A gateway is tried before it's kept (paso 1); then its
// models and its levels are chosen (pasos 2 y 3, the page draws them with `onAdded`).
// The token, while the workspace has no subscription account: it has one.

type How = 'token' | 'gateway';

export function AddConnection({
  slug,
  token,
  after,
  onAdded,
  start = false,
}: {
  slug: string;
  // Open from the start: the workspace has none yet.
  start?: boolean;
  // Whether a subscription's token can still be added; without it, a gateway only.
  token: boolean;
  after: (next: unknown) => Promise<void>;
  // The connection added, for its levels.
  onAdded: (id: string) => void;
}) {
  const shell = useShell();
  const [open, setOpen] = useState(start);
  const [how, setHow] = useState<How>(token ? 'token' : 'gateway');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    setOpen(false);
    setError(null);
  };
  const run = async (send: () => Promise<unknown>, done: (next: Workspaces) => void) => {
    setBusy(true);
    setError(null);
    try {
      const next = (await send()) as Workspaces;
      await after(next);
      done(next);
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!open)
    return (
      <div className="conn-add">
        <button className="btn-s" data-connadd onClick={() => setOpen(true)}>
          Agregar una conexión
        </button>
      </div>
    );

  const head = (
    <>
      {how === 'gateway' ? <span className="conn-step">Paso 1 de 3 · Conexión</span> : null}
      <b>Nueva conexión de Claude</b>
      {token ? (
        <span className="seg" role="group" aria-label="Cómo se conecta">
          <button type="button" aria-pressed={how === 'token'} onClick={() => setHow('token')} data-connhow="token">
            Token de la suscripción
          </button>
          <button type="button" aria-pressed={how === 'gateway'} onClick={() => setHow('gateway')} data-connhow="gateway">
            Gateway
          </button>
        </span>
      ) : null}
    </>
  );

  return (
    <div className="aj-row">
      {how === 'gateway' ? (
        <GatewayFields
          initial={{ name: '', url: '', key: '' }}
          busy={busy}
          error={error}
          head={head}
          onCancel={close}
          onSubmit={(draft) =>
            void run(
              () => ok(client.api.settings.workspaces[':slug'].gateways.$post({ param: { slug }, json: { ...draft } })),
              (next) => {
                shell.toast(`Conectado: ${draft.name.trim()}. Falta elegir sus modelos y sus niveles.`);
                if (next.connected) onAdded(next.connected);
              },
            )
          }
        />
      ) : (
        <div className="conn-form">
          {head}
          <label>
            Token
            <TokenField
              label="Token de Claude"
              placeholder="sk-ant-oat…"
              disabled={busy}
              data-intclaudetoken
              onSave={(el) => {
                const value = el.value.trim();
                if (!value) return;
                void run(
                  () => ok(client.api.settings.workspaces[':slug'].claude.$post({ param: { slug }, json: { token: value } })),
                  () => shell.toast('Guardado: el workspace queda conectado a Claude.'),
                );
              }}
            />
            <small>
              Sácalo con <code>docker compose exec ronin claude setup-token</code> y pégalo aquí. Dura un año y no se vuelve a mostrar.
            </small>
          </label>
          {error ? (
            <div className="conn-err" role="alert">
              {error}
            </div>
          ) : null}
          <div className="acts">
            <button type="button" className="btn-s" onClick={close} disabled={busy}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

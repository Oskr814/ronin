import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { ago } from '@ui/time.js';
import { Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import type { CodexAccount, CodexLogin, WorkspaceRow } from '@apps/dashboard/src/pages/settings/model.js';
import { LoginRow, useCodexCall, useCodexRead } from './Login.js';

// The section Cuenta of a workspace's Codex (#1019): sign an account in, or
// use one the installation already has; once there, its state and Quitar.

export function CodexAccountSec({ w, mine, accounts }: { w: WorkspaceRow; mine: CodexAccount | undefined; accounts: CodexAccount[] }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const read = useCodexRead();
  const call = useCodexCall();
  const name = useRef<HTMLInputElement>(null);
  const chosen = useRef<HTMLSelectElement>(null);
  // A login of this workspace's account already under way (the page was opened again) goes on.
  const [login, setLogin] = useState<CodexLogin | null>(mine?.login?.step === 'waiting' ? mine.login : null);
  const [busy, setBusy] = useState(false);
  const slug = w.slug;
  const others = accounts.filter((a) => !a.workspaces.includes(slug) && a.signedIn);

  const start = async (account: string) => {
    setBusy(true);
    const state = await call(
      () => ok(client.api.settings.workspaces[':slug'].codex.login.$post({ param: { slug }, json: { account } })),
      'No se pudo iniciar sesión en Codex.',
    );
    setBusy(false);
    if (state) setLogin(state as CodexLogin);
  };
  const use = async () => {
    const account = chosen.current?.value;
    if (!account) return;
    const next = await call(() => ok(client.api.settings.workspaces[':slug'].codex.$post({ param: { slug }, json: { account } })), 'No se guardó.');
    if (!next) return;
    queryClient.setQueryData(['settings', 'codex'], next);
    await read();
    shell.toast(`Guardado: la cuenta ${account} de Codex queda conectada a ${w.name}.`);
  };
  const remove = async () => {
    const claude = w.agents.some((a) => a.integration === 'claude');
    if (
      !confirm(`¿Quitar la cuenta de Codex de ${w.name}? Si corre sus tareas, ${claude ? 'vuelve a Claude' : 'ronin no toma trabajo hasta que conectes otra'}.`)
    )
      return;
    const next = await call(() => ok(client.api.settings.workspaces[':slug'].codex.remove.$post({ param: { slug } })), 'No se quitó.');
    if (!next) return;
    queryClient.setQueryData(['settings', 'codex'], next);
    await read();
    shell.toast(claude ? `Listo: Claude corre las tareas de ${w.name}.` : `Listo: ${w.name} queda sin cuenta de Codex.`);
  };

  if (login) return <Sec title="Cuenta">{<LoginRow login={login} workspace={w.name} onEnd={() => setLogin(null)} />}</Sec>;

  const removeButton = (
    <button className="btn-s danger" data-intcodexremove onClick={() => void remove()}>
      Quitar
    </button>
  );
  if (mine && (mine.lostAt || !mine.signedIn))
    return (
      <Sec title="Cuenta">
        <Row
          label={`Codex · ${mine.account}`}
          desc={
            <>
              <span className="bad">● Sin sesión</span>
              {mine.lostAt ? ` desde ${ago(mine.lostAt)}` : ''}: ninguna tarea corre con ella hasta que vuelvas a iniciarla.
            </>
          }
          ctl={
            <span className="aj-ctl-row">
              <button className="btn-s primary" data-intcodexlogin disabled={busy} onClick={() => void start(mine.account)}>
                Iniciar sesión
              </button>
              {removeButton}
            </span>
          }
        />
      </Sec>
    );
  if (mine)
    return (
      <Sec title="Cuenta">
        <Row
          label={`Codex · ${mine.account}`}
          desc={
            <>
              <span className="ok-t">● Conectada</span>
              {mine.plan ? ` · ${mine.plan}` : ''}
              {mine.email ? ` · ${mine.email}` : ''}
            </>
          }
          ctl={removeButton}
        />
      </Sec>
    );

  return (
    <Sec title="Cuenta">
      <Row
        label="Conectar"
        desc="Con la cuenta de ChatGPT que paga Codex. ronin da un código para ingresarlo en el navegador."
        ctl={
          <span className="aj-ctl-row">
            <input ref={name} className="aj-in mono" defaultValue={slug} spellCheck={false} aria-label="Nombre de la cuenta de Codex" data-intcodexaccount />
            <button className="btn-s primary" data-intcodexlogin disabled={busy} onClick={() => void start(name.current?.value.trim() ?? '')}>
              Iniciar sesión
            </button>
          </span>
        }
      />
      {others.length ? (
        <Row
          label="Una cuenta ya conectada"
          desc="La sesión es de la instalación: otro workspace puede usar la misma cuenta, sin iniciar sesión otra vez."
          ctl={
            <span className="aj-ctl-row">
              <select ref={chosen} className="aj-in" aria-label="Cuenta de Codex ya conectada" data-intcodexother>
                {others.map((a) => (
                  <option key={a.account} value={a.account}>
                    {a.account}
                    {a.email ? ` · ${a.email}` : ''}
                  </option>
                ))}
              </select>
              <button className="btn-s" data-intcodexuse onClick={() => void use()}>
                Usar
              </button>
            </span>
          }
        />
      ) : null}
    </Sec>
  );
}

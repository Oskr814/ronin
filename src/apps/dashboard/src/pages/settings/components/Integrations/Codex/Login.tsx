import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import type { CodexLogin } from '@apps/dashboard/src/pages/settings/model.js';

// A Codex account's login from Ajustes (#1019): ronin runs `codex login
// --device-auth` with the account's folder and shows its link and its code;
// the person enters it in the browser, and the page asks how it's going
// until codex ends. Not a change of Ajustes: the page isn't drawn again
// while it waits (it would forget the code), only what it reads.

const POLL_MS = 2_000;

const left = (iso: string, now: number) => {
  const s = Math.max(0, Math.round((Date.parse(iso) - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

// Read again what the login changed: the account, the workspace's agents, what's missing.
export function useCodexRead() {
  const queryClient = useQueryClient();

  return () =>
    Promise.all(
      [
        ['settings', 'codex'],
        ['settings', 'workspaces'],
        ['settings', 'integrations'],
        // Its levels (#1438): the next thing to choose.
        ['settings', 'models-page'],
        ['settings', 'models'],
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    );
}

// Calls the API outside a change: a session that ended says so, the rest is a toast.
export function useCodexCall() {
  const shell = useShell();

  return async <T,>(call: () => Promise<T>, fail: string): Promise<T | null> => {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) shell.unauthorized(error.message);
      else shell.toast(`${fail} ${(error as Error).message}`);
      return null;
    }
  };
}

// The login under way: its code, until it ends. `onEnd`: it's over, however it ended.
export function LoginRow({ login, workspace, onEnd }: { login: CodexLogin; workspace: string; onEnd: () => void }) {
  const shell = useShell();
  const read = useCodexRead();
  const call = useCodexCall();
  const [now, setNow] = useState(Date.now());
  const [state, setState] = useState(login);
  const account = state.account;

  useEffect(() => {
    if (state.step !== 'waiting') return;

    const tick = setInterval(() => setNow(Date.now()), 1_000);
    const poll = setInterval(() => {
      void ok(client.api.settings.codex[':account'].login.$get({ param: { account } }))
        .then((next) => setState(next as CodexLogin))
        .catch(() => {});
    }, POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [state.step, account]);

  useEffect(() => {
    if (state.step === 'waiting') return;

    if (state.step === 'done') shell.toast(`Guardado: la cuenta ${account} de Codex queda conectada a ${workspace}.`);
    else if (state.step === 'expired') shell.toast('El código venció sin que se ingresara. Se puede volver a intentar.');
    else if (state.step === 'failed') shell.toast(`No se pudo iniciar sesión en Codex. ${state.error ?? ''}`.trim());
    void read().then(onEnd);
    // Once, when the login ends: the rest is what it ended with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.step]);

  const cancel = async () => {
    const next = await call(() => ok(client.api.settings.codex[':account'].login.cancel.$post({ param: { account } })), 'No se pudo cancelar.');
    if (next) setState(next as CodexLogin);
  };
  const copy = () =>
    void navigator.clipboard
      ?.writeText(state.code ?? '')
      .then(() => shell.toast('Código copiado.'))
      .catch(() => shell.toast('No se pudo copiar el código.'));

  return (
    <Row
      label={`Codex · ${account}`}
      desc="Iniciando sesión"
      ctl={
        <button className="btn-s" data-intcodexcancel onClick={() => void cancel()}>
          Cancelar
        </button>
      }
      wide={
        <>
          <div>
            Abre{' '}
            <a href={state.url} target="_blank" rel="noreferrer">
              {state.url?.replace(/^https?:\/\//, '')}
            </a>
            , inicia sesión con la cuenta de ChatGPT e ingresa este código:
          </div>
          <div className="cx-code">
            <b className="mono" data-intcodexcode>
              {state.code}
            </b>
            <button className="btn-s" onClick={copy}>
              Copiar
            </button>
            {state.expiresAt ? <small className="m">Esperando… vence en {left(state.expiresAt, now)}</small> : null}
          </div>
        </>
      }
    />
  );
}

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { RoninAccount, User as UserData } from '@apps/dashboard/src/pages/settings/model.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';

// Their account of ronin (#617): the email they enter with, and its link
// to set the password; or, without one, the email to give it with (the
// portal's account with that email, if there's one).
export function AccountRow({ login, account, me }: { login: string; account: RoninAccount | null; me: boolean }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (what: () => Promise<{ account: RoninAccount | null; sent?: boolean; url?: string }>, done: (r: { sent?: boolean }) => string) => {
    setBusy(true);
    try {
      const out = await what();
      queryClient.setQueryData<UserData>(['settings', 'user', login], (x) => x && { ...x, account: out.account });
      void queryClient.invalidateQueries({ queryKey: ['settings', 'users'] });
      setLink(out.url ?? null);
      shell.toast(done(out));
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return shell.unauthorized(error.message);
      shell.toast(`No se pudo. ${(error as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const users = client.api.settings.users[':login'];
  const give = () =>
    run(
      async () => (await ok(users.account.$post({ param: { login }, json: { email } }))) as never,
      (r) => (r.sent ? `Le llegó a ${email} el enlace para crear su contraseña.` : 'Cuenta dada. El correo no salió: pásale el enlace.'),
    );
  const resend = () =>
    run(
      async () => (await ok(users.account.link.$post({ param: { login } }))) as never,
      (r) => (r.sent ? 'Le mandamos un enlace nuevo.' : 'El correo no salió: pásale el enlace.'),
    );
  const take = () => {
    if (!confirm(`¿Quitarle a @${login} su cuenta? Deja de poder entrar al tablero; la cuenta sigue para el portal.`)) return;
    void run(
      async () => (await ok(users.account.remove.$post({ param: { login } }))) as never,
      () => 'Ya no entra al tablero.',
    );
  };
  const linkNote = link ? (
    <span>
      El enlace (vale 24 horas, una sola vez): <code className="aj-link">{link}</code>
    </span>
  ) : null;
  if (!account)
    return (
      <Row
        label="Cuenta de ronin"
        desc="Con la que entra al tablero. Si el portal ya tiene una cuenta con ese correo, es esa: desde ahora es la misma."
        ctl={
          <div className="aj-inline">
            <input
              className="aj-in"
              type="email"
              maxLength={254}
              data-ajaccount
              value={email}
              placeholder="persona@gmail.com"
              aria-label="Correo de su cuenta"
              onChange={(event) => setEmail(event.target.value)}
            />
            <button className="btn-s primary" disabled={busy || !email.trim()} onClick={() => void give()}>
              Dar cuenta
            </button>
          </div>
        }
        src={linkNote ?? <span className="warn-t">Sin cuenta: no puede entrar al tablero.</span>}
      />
    );
  return (
    <Row
      label="Cuenta de ronin"
      desc={
        account.disabled
          ? 'La cuenta está desactivada (desde el portal): no entra.'
          : account.hasPassword
            ? 'Entra con este correo y su contraseña. Si la olvidó, se la cambia desde «¿Olvidaste tu contraseña?» o con un enlace de aquí.'
            : 'Todavía no creó su contraseña: tiene un enlace para hacerlo.'
      }
      ctl={
        <div className="aj-inline">
          <span className="mono">{account.email}</span>
          <button className="btn-s" disabled={busy || account.disabled} onClick={() => void resend()}>
            {account.hasPassword ? 'Enlace para cambiarla' : 'Invitar de nuevo'}
          </button>
          {me ? null : (
            <button className="btn-s danger" disabled={busy} onClick={take}>
              Quitar
            </button>
          )}
        </div>
      }
      src={linkNote}
    />
  );
}

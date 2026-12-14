import { useEffect, useState, type FormEvent } from 'react';
import { LINK_ENTRY, S } from './state.js';

// Entering the dashboard (#617): with the email and the password of the
// person's account of ronin; the forgotten password, by a link by email;
// and that link's page, /contrasena, which sets it (an invitation, the
// first time). With one person (#503), the link of scripts/local.sh.

export const PASSWORD_PATH = '/contrasena';

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const said = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(said?.error ?? `No se pudo (${response.status}). Vuelve a intentarlo.`);
  }
  return (response.status === 204 ? null : response.json()) as Promise<T>;
}

// In: the page again, where the person was (the dashboard's start, from the link's page).
const enter = () => location.replace(location.pathname === PASSWORD_PATH ? '/' : location.pathname + location.search + location.hash);

function Card({ title, lead, children }: { title: string; lead?: string; children: React.ReactNode }) {
  return (
    <div className="login-card">
      <span className="seal seal-lg" aria-hidden="true">
        浪人
      </span>
      <h1>{title}</h1>
      {lead ? <p>{lead}</p> : null}
      {children}
    </div>
  );
}

function SignIn() {
  const [forgot, setForgot] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const switchTo = (toForgot: boolean) => {
    setForgot(toForgot);
    setError(null);
    setInfo(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      if (forgot) {
        await post('/api/auth/forgot', { email });
        setInfo('Si tu correo tiene una cuenta en este tablero, te llegará un enlace en unos minutos. Revisa también el correo no deseado.');
      } else {
        await post('/api/auth/login', { email, password });
        enter();
        return;
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };

  const why = S.login?.why;
  return (
    <Card title={forgot ? '¿Olvidaste tu contraseña?' : 'ronin'} lead={forgot ? 'Escribe tu correo y te mandamos un enlace para crear una nueva.' : undefined}>
      {why && !forgot ? (
        <p className="bad" id="login-why">
          {why}
        </p>
      ) : null}
      <form className="login-form" onSubmit={(event) => void submit(event)}>
        <label className="field">
          Correo
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
        </label>
        {forgot ? null : (
          <label className="field">
            Contraseña
            <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        )}
        {error ? (
          <p className="bad" role="alert">
            {error}
          </p>
        ) : null}
        {info ? <p className="ok">{info}</p> : null}
        <button className="btn" type="submit" disabled={busy}>
          {forgot ? (busy ? 'Enviando…' : 'Mandarme el enlace') : busy ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
      <button type="button" className="linkish" onClick={() => switchTo(!forgot)}>
        {forgot ? 'Volver a entrar' : '¿Olvidaste tu contraseña?'}
      </button>
      {forgot ? null : <p className="login-note">¿No tienes cuenta? Pídesela a un administrador de ronin.</p>}
    </Card>
  );
}

type Link = { name: string; email: string; login: string; kind: 'invite' | 'reset' };

function SetPassword() {
  const token = new URLSearchParams(location.search).get('token');
  // undefined while it's asked; null when the link is no good.
  const [link, setLink] = useState<Link | null | undefined>(undefined);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setError('Al enlace le falta una parte. Ábrelo de nuevo desde el correo.');
      setLink(null);
      return;
    }
    post<Link>('/api/auth/link', { token }).then(setLink, (e: Error) => {
      setError(e.message);
      setLink(null);
    });
  }, [token]);

  if (link === undefined) return null;
  if (link === null)
    return (
      <Card title="Enlace no válido">
        <p className="bad" role="alert">
          {error}
        </p>
        <a className="linkish" href="/">
          Ir a entrar
        </a>
      </Card>
    );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (password !== again) {
      setError('Las dos contraseñas no coinciden.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await post('/api/auth/password', { token, password });
      enter();
      return;
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };

  const invite = link.kind === 'invite';
  return (
    <Card title={invite ? 'Crea tu contraseña' : 'Cambia tu contraseña'} lead={`${link.name} · ${link.email}`}>
      <form className="login-form" onSubmit={(event) => void submit(event)}>
        <label className="field">
          Contraseña nueva
          <input type="password" autoComplete="new-password" minLength={10} required value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
          <small>Al menos 10 caracteres.</small>
        </label>
        <label className="field">
          Repítela
          <input type="password" autoComplete="new-password" minLength={10} required value={again} onChange={(e) => setAgain(e.target.value)} />
        </label>
        {error ? (
          <p className="bad" role="alert">
            {error}
          </p>
        ) : null}
        <button className="btn" type="submit" disabled={busy}>
          {busy ? 'Guardando…' : invite ? 'Crear contraseña y entrar' : 'Cambiar contraseña y entrar'}
        </button>
      </form>
    </Card>
  );
}

export function Login() {
  const passwordPage = location.pathname === PASSWORD_PATH;
  return (
    <div id="login" className="login" hidden={!S.login}>
      {!S.login ? null : passwordPage ? (
        <SetPassword />
      ) : S.entry === 'link' ? (
        <Card title="ronin">
          <p id="login-link">{LINK_ENTRY}</p>
          <p className="bad" id="login-why" hidden={!S.login.why}>
            {S.login.why ?? ''}
          </p>
        </Card>
      ) : (
        <SignIn />
      )}
    </div>
  );
}

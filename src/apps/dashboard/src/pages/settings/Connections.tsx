import { useState } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { useCommonWords, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { Row, Sec, SectionLink, Source, useChange } from './parts.js';
import { hhmm, what } from './model.js';
import type { Data } from './Settings.js';

// Instalación (#501; it was Conexiones): what ronin itself needs from
// .env, which isn't a workspace's integration. The values never go through
// the dashboard: this only says whether they're there. GitHub and the agents
// are each workspace's (Workspaces); the mail is the installation's, here.
export function Installation({ data }: { data: Data }) {
  const shell = useShell();
  const change = useChange();
  const [busy, setBusy] = useState(false);
  const c = data.connections;
  const testMail = async () => {
    setBusy(true);
    await change(
      async () => {
        const { to } = (await ok(client.api.settings.connections.mail.$post())) as { to: string };
        shell.toast(`Listo: mira tu correo (${to}).`);
      },
      (message) => message,
    );
    setBusy(false);
  };
  if (!c)
    return (
      <>
        <h1>Instalación</h1>
        <div className="empty">Leyendo…</div>
      </>
    );
  const st = (good: boolean, yes = 'Configurado', no = 'Falta') => (good ? <span className="ok-t">● {yes}</span> : <span className="bad">○ {no}</span>);
  return (
    <>
      <h1>Instalación</h1>
      <p className="lead">
        Lo que ronin necesita de <code>.env</code> del servidor: aquí solo se ve si está. Con qué trabaja cada equipo (GitHub, Claude) está en su{' '}
        <SectionLink to="workspaces">workspace</SectionLink>.
      </p>
      <Sec title="Credenciales">
        <Row
          label="Clave de las integraciones"
          desc="Cifra las credenciales de las integraciones en la base. Perderla es volver a conectarlas todas: va en el respaldo de .env."
          ctl={st(c.connectionsKey)}
          src={<Source name="RONIN_CONNECTIONS_KEY" />}
        />
      </Sec>
      <Sec title="GitHub">
        <Row
          label="OAuth App del tablero"
          desc="Con la que se entra al tablero."
          ctl={st(c.oauth)}
          src={<Source name="DASHBOARD_GITHUB_CLIENT_ID / _SECRET" />}
        />
        <Row label="Secreto de los webhooks" ctl={st(c.webhookSecret)} src={<Source name="WEBHOOK_SECRET" />} />
      </Sec>
      <Sec
        title="Avisos"
        lead="Opcional: el remitente de todos los correos de ronin, al equipo y al portal, en todos los workspaces. Sin él, los bloqueos se ven solo en el tablero."
      >
        <Row
          label="Gmail"
          desc="La cuenta con la que ronin manda los correos."
          ctl={<span className="aj-ro">{c.mail?.user || 'Sin configurar'}</span>}
          src={
            <>
              {c.mail?.user && !c.mail.password ? <span className="bad">○ Falta la contraseña de aplicación</span> : null}
              <Source name="GMAIL_USER / GMAIL_APP_PASSWORD" />
            </>
          }
        />
        {c.mail?.user ? (
          <Row
            label="Probar"
            desc="Te manda un correo de prueba a ti, al de tu Perfil."
            ctl={
              <button className="btn-s" data-ajtestmail disabled={busy} onClick={testMail}>
                {busy ? 'Mandando…' : 'Mandar prueba'}
              </button>
            }
          />
        ) : null}
      </Sec>
      <Sec title="Sesiones">
        <Row
          label="Firma del tablero"
          desc="Cambiarla cierra todas las sesiones."
          ctl={st(c.sessions.dashboard)}
          src={<Source name="DASHBOARD_SESSION_SECRET" />}
        />
        <Row
          label="Firma del portal"
          ctl={st(c.sessions.portal, 'Configurado', 'Falta: el portal está apagado')}
          src={<Source name="PORTAL_SESSION_SECRET" />}
        />
      </Sec>
    </>
  );
}

// Registro: every change made in Ajustes. It isn't deleted.
export function Log({ data }: { data: Data }) {
  const words = useCommonWords();
  const list = data.log;
  const rows = !list ? (
    <div className="aj-row">
      <span className="m">Cargando…</span>
    </div>
  ) : !list.length ? (
    <div className="aj-row">
      <span className="m">Todavía nadie cambió nada.</span>
    </div>
  ) : (
    list.map((e, i) => (
      <div className="aj-log" key={i}>
        <span className="t" title={new Date(e.at).toLocaleString('es')}>
          {new Date(e.at).toLocaleDateString('es', { day: 'numeric', month: 'short' })} {hhmm(e.at)}
        </span>
        <span className="w">{e.login}</span>
        <div>
          <b>{what(e.what, words)}</b>
          <div>
            <span className="from">{e.from}</span> → <span className="to">{e.to}</span>
          </div>
        </div>
      </div>
    ))
  );
  return (
    <>
      <h1>Registro</h1>
      <p className="lead">Cada cambio en Ajustes: quién, cuándo, qué había y qué quedó. No se borra.</p>
      <div className="aj-card">{rows}</div>
    </>
  );
}

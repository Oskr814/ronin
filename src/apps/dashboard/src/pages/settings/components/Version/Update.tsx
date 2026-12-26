import { useState } from 'react';
import { Command } from '@apps/dashboard/src/lib/Command.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { startUpdate, type Release, type VersionData } from '@apps/dashboard/src/shell/version/query.js';

// How a version is installed (#1357): with one click where the machine lets
// it, or with the command that does it there.

export function UpdateButton({ version, children }: { version: string; children: string }) {
  const shell = useShell();
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    await startUpdate(version).catch((error: Error) => shell.toast(error.message));
    setBusy(false);
  };

  return (
    <button className="btn-s primary" disabled={busy} onClick={() => void start()}>
      {children}
    </button>
  );
}

const where = (server: boolean) => (server ? 'En el servidor' : 'En esta máquina');

export function ByHand({ data }: { data: VersionData }) {
  return (
    <div className="up-cmd">
      <small>
        {where(data.server)}, desde la carpeta de la instalación
        {data.server ? (
          <>
            {' '}
            y después de respaldar (<code>scripts/backup.sh</code>)
          </>
        ) : null}
        :
      </small>
      <Command code={data.command} />
    </div>
  );
}

const Github = ({ release }: { release: Release }) => (
  <a className="btn-s" href={release.url} target="_blank" rel="noreferrer">
    Ver en GitHub
  </a>
);

export function Install({ data, release }: { data: VersionData; release: Release }) {
  if (!data.oneClick) return <ByHand data={data} />;

  return (
    <div className="up-notes">
      <small>
        Antes respalda la base.{' '}
        {data.server
          ? 'El tablero se corta unos segundos, y las corridas en curso terminan sin cortarse.'
          : 'Espera a que terminen las corridas en curso, y el tablero se corta unos segundos.'}
      </small>
      <div className="up-acts">
        <UpdateButton version={release.version}>Actualizar</UpdateButton>
        <Github release={release} />
      </div>
    </div>
  );
}

// Next to the title, where nothing else goes with it.
export const Notice = ({ data, release }: { data: VersionData; release: Release }) => (data.oneClick ? null : <Github release={release} />);

export function OneClick({ data }: { data: VersionData }) {
  if (!data.installed) return null;
  if (data.oneClick)
    return (
      <Row
        label="Actualizar con un clic"
        desc={
          <>
            Lo hace un servicio {data.server ? 'del servidor' : 'de esta máquina'}, que solo pasa a versiones publicadas. Se quita con{' '}
            <code>scripts/updates.sh disable</code>.
          </>
        }
        ctl={<span className="ok-t">● Habilitado</span>}
      />
    );

  return (
    <Row
      label="Actualizar con un clic"
      desc={`Agrega un servicio ${data.server ? 'al servidor' : 'a esta máquina'}, que solo pasa a versiones publicadas. Hace falta una versión reciente de gh, con la sesión iniciada.`}
      ctl={<span className="m">○ Sin habilitar</span>}
      wide={
        <div className="up-cmd">
          <small>{where(data.server)}, desde la carpeta de la instalación:</small>
          <Command code="scripts/updates.sh enable" />
        </div>
      }
    />
  );
}

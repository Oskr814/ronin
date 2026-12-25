import { useState } from 'react';
import { Command } from '@apps/dashboard/src/lib/Command.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { checkVersion, dayOf, daysAgo, useVersion, type VersionData } from '@apps/dashboard/src/shell/version/query.js';
import { ago, useNow } from '@ui/time.js';
import { Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { Notes, PendingNotes } from './Notes.js';

// Instalación → Versión (#1357): the one that runs, what the newer ones
// bring, and the command that installs them on its machine.

function Update({ data }: { data: VersionData }) {
  return (
    <div className="up-cmd">
      <small>
        {data.server ? (
          <>
            En el servidor, desde la carpeta de la instalación y después de respaldar (<code>scripts/backup.sh</code>):
          </>
        ) : (
          'En esta máquina, desde la carpeta de la instalación:'
        )}
      </small>
      <Command code={data.command} />
    </div>
  );
}

function Check({ data }: { data: VersionData }) {
  const shell = useShell();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    const now = await checkVersion().catch((error: Error) => shell.toast(error.message));
    setBusy(false);
    if (!now) return;

    if (now.failed) shell.toast('No se pudo comprobar: GitHub no responde. Se puede volver a intentar.');
    else if (data.installed && !now.pending.length) shell.toast('No hay una versión nueva.');
  };

  return (
    <button className="btn-s" disabled={busy} onClick={() => void check()}>
      {busy ? 'Comprobando…' : 'Comprobar ahora'}
    </button>
  );
}

export function Version() {
  const { data, pending, next, many } = useVersion();
  const now = useNow();
  if (!data?.pending) return null;

  const [last] = pending;
  const github = last ? (
    <a className="btn-s" href={last.url} target="_blank" rel="noreferrer">
      Ver en GitHub
    </a>
  ) : null;
  const checked = data.checkedAt ? `comprobado ${ago(data.checkedAt, now)}` : 'sin comprobar todavía';

  return (
    <Sec title="Versión">
      {!data.installed ? (
        <Row
          label="Construida en esta máquina"
          desc={data.latest ? `Última versión publicada: ${data.latest}` : 'No es una versión publicada.'}
          ctl={<Check data={data} />}
          wide={data.latest ? <Update data={data} /> : null}
        />
      ) : !next ? (
        <Row
          label={
            <>
              <span className="ok-t">●</span> {data.checkedAt ? 'Al día' : data.installed}
            </>
          }
          desc={`${data.checkedAt ? `${data.installed} · ` : ''}${checked}${data.failed ? ' · la última vez no se pudo' : ''}`}
          ctl={<Check data={data} />}
        />
      ) : many ? (
        <Row
          label={
            <>
              <span className="conn-warn">●</span> {pending.length} actualizaciones pendientes
            </>
          }
          desc={`Tienes ${data.installed}, de ${daysAgo(dayOf(data.installed))}`}
          ctl={github}
          wide={
            <>
              <PendingNotes pending={pending} />
              <Update data={data} />
            </>
          }
        />
      ) : (
        <Row
          label={`Versión nueva: ${next}`}
          desc={`Publicada ${daysAgo(last.publishedAt)} · tienes ${data.installed}`}
          ctl={github}
          wide={
            <>
              <Notes pending={pending} />
              <Update data={data} />
            </>
          }
        />
      )}
    </Sec>
  );
}

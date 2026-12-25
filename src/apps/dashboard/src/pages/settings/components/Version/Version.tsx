import { useState } from 'react';
import { Row, Sec } from '@apps/dashboard/src/pages/settings/parts.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { checkVersion, dayOf, daysAgo, useVersion, type VersionData } from '@apps/dashboard/src/shell/version/query.js';
import { failureOf } from '@apps/dashboard/src/shell/version/steps.js';
import { ago, useNow } from '@ui/time.js';
import { Going } from './Going.js';
import { Notes, PendingNotes } from './Notes.js';
import { ByHand, Install, Notice, OneClick, UpdateButton } from './Update.js';

// Instalación → Versión (#1357): the one that runs, what the newer ones
// bring, and how they're installed: with one click or by hand.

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

function Built({ data }: { data: VersionData }) {
  return (
    <Row
      label="Construida en esta máquina"
      desc={data.latest ? `Última versión publicada: ${data.latest}` : 'No es una versión publicada.'}
      ctl={<Check data={data} />}
      wide={data.latest ? <ByHand data={data} /> : null}
    />
  );
}

const DAY_MS = 24 * 60 * 60_000;

function UpToDate({ data }: { data: VersionData }) {
  const now = useNow();
  const { update, installed, checkedAt } = data;
  const recent = update?.state === 'done' && update.version === installed && now - Date.parse(update.at) < DAY_MS ? update : null;
  const since = recent
    ? `actualizado ${ago(recent.at, now)}${recent.by ? ` por ${recent.by}` : ''}`
    : checkedAt
      ? `comprobado ${ago(checkedAt, now)}`
      : 'sin comprobar todavía';

  return (
    <Row
      label={
        <>
          <span className="ok-t">●</span> {checkedAt ? 'Al día' : installed}
        </>
      }
      desc={`${checkedAt ? `${installed} · ` : ''}${since}${data.failed ? ' · la última vez no se pudo' : ''}`}
      ctl={<Check data={data} />}
    />
  );
}

function Pending({ data }: { data: VersionData }) {
  const { pending, many } = useVersion();
  const [last] = pending;

  return (
    <Row
      label={
        many ? (
          <>
            <span className="conn-warn">●</span> {pending.length} actualizaciones pendientes
          </>
        ) : (
          `Versión nueva: ${last.version}`
        )
      }
      desc={many ? `Tienes ${data.installed}, de ${daysAgo(dayOf(data.installed!))}` : `Publicada ${daysAgo(last.publishedAt)} · tienes ${data.installed}`}
      ctl={<Notice data={data} release={last} />}
      wide={
        <>
          {many ? <PendingNotes pending={pending} /> : <Notes pending={pending} />}
          <Install data={data} release={last} />
        </>
      }
    />
  );
}

function Now({ data }: { data: VersionData }) {
  const { kind, update } = useVersion();
  if (kind === 'going') return <Going update={update!} installed={data.installed} server={data.server} />;
  if (kind === 'failed') {
    const runner = update!.reason === 'runner';

    return (
      <Row
        label={`No se pudo actualizar a ${update!.version}`}
        desc={
          <>
            {failureOf(update!, data)} El detalle está en la carpeta de la instalación, en <code>{data.server ? 'updates.log' : 'updates-personal.log'}</code>.
          </>
        }
        ctl={data.oneClick && !runner ? <UpdateButton version={update!.version}>Volver a intentar</UpdateButton> : null}
      />
    );
  }
  if (!data.installed) return <Built data={data} />;

  return kind === 'new' ? <Pending data={data} /> : <UpToDate data={data} />;
}

export function Version() {
  const { data } = useVersion();
  if (!data?.pending) return null;

  return (
    <Sec title="Versión">
      <Now data={data} />
      <OneClick data={data} />
    </Sec>
  );
}

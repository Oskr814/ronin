import { useState } from 'react';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import { useProgress } from '@apps/dashboard/src/lib/programs/progress.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { cancelUpdate, type Update } from '@apps/dashboard/src/shell/version/query.js';
import { stepsOf, type StepLine } from '@apps/dashboard/src/shell/version/steps.js';

// An update's steps while it goes (#1357), and how much of the download came.

const MARK = { done: '✓', todo: '○', skipped: '–' };

function Download({ update }: { update: Update }) {
  const elapsedMs = Date.now() - Date.parse(update.startedAt);
  const { bar, amount } = useProgress({ step: 'installing', got: update.bytes, bytes: update.total, elapsedMs, quietMs: 0 });

  return (
    <>
      {amount}
      {bar}
    </>
  );
}

function Line({ line, update }: { line: StepLine; update: Update }) {
  return (
    <li className={line.kind}>
      <i>{line.kind === 'now' ? <span className="up-spin" aria-hidden="true" /> : MARK[line.kind]}</i>
      <span>{line.text}</span>
      {line.kind === 'now' && line.step === 'download' && update.total ? <Download update={update} /> : null}
    </li>
  );
}

export function Going({ update, installed, server }: { update: Update; installed: string | null; server: boolean }) {
  const shell = useShell();
  const [busy, setBusy] = useState(false);
  const cancel = async () => {
    setBusy(true);
    await cancelUpdate().catch((error: Error) => shell.toast(error.message));
  };

  return (
    <Row
      label={`Actualizando a ${update.version}`}
      desc={installed === update.version ? 'El tablero ya está en la versión nueva.' : 'Todo sigue funcionando mientras se descarga.'}
      ctl={
        update.step === 'download' ? (
          <button className="btn-s" disabled={busy} onClick={() => void cancel()}>
            {busy ? 'Cancelando…' : 'Cancelar'}
          </button>
        ) : null
      }
      wide={
        <ol className="up-steps" aria-live="polite">
          {stepsOf(update, server).map((line) => (
            <Line key={line.step} line={line} update={update} />
          ))}
        </ol>
      }
    />
  );
}

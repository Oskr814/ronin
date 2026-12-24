import { useState } from 'react';
import { ago, useNow } from '@ui/time.js';
import { Row } from '@apps/dashboard/src/pages/settings/parts.js';
import { useProgress } from '@apps/dashboard/src/lib/programs/progress.js';
import { isGoing } from '@apps/dashboard/src/lib/programs/query.js';
import { retryText } from '@apps/dashboard/src/lib/programs/text.js';
import type { Runner } from './query.js';

const GB = 1024 ** 3;
const gb = (bytes: number) => Math.round(bytes / GB);

function State({ r, now }: { r: Runner; now: number }) {
  if (r.state === 'waiting')
    return r.codeUntil ? (
      <span className="conn-warn">○ Esperando a la máquina</span>
    ) : (
      <>
        <span className="conn-warn">○ Sin conectar</span> · el código venció
      </>
    );
  if (r.state === 'lost')
    return (
      <>
        <span className="conn-crit">● Sin conexión</span> · respondió por última vez {ago(r.lastSeenAt!, now)}
      </>
    );

  const m = r.machine;
  // Without its agent's program (#1381) it takes no run.
  if (m?.program?.step === 'failed')
    return (
      <>
        <span className="conn-crit">● Sin {m.program.name}</span> · {m.program.why} No toma trabajo. {retryText(m.program.retryAt)}
      </>
    );
  if (m?.program)
    return (
      <>
        <span className="conn-warn">● Preparándose</span> · instalando {m.program.name}. Toma trabajo al terminar.
      </>
    );

  const load = m ? ` · CPU ${Math.round(m.cpu * 100)}% · memoria ${gb(m.memUsedBytes)} de ${gb(m.memTotalBytes)} GB` : '';
  if (r.paused.length)
    return (
      <>
        <span className="conn-warn">● En pausa</span>
        {r.paused.includes('machine') ? ' desde la máquina' : ''}
        {load}
      </>
    );

  return (
    <>
      <span className="ok-t">● Conectado</span>
      {r.running.length ? ` · ${r.running.length} de ${r.slots} turnos en uso` : ''}
      {load}
    </>
  );
}

type Preparing = NonNullable<NonNullable<Runner['machine']>['program']>;

const Bar = ({ p }: { p: Preparing }) => {
  const { bar, amount } = useProgress(p);

  return (
    <div className="in-runner">
      {bar}
      {amount}
    </div>
  );
};

export interface RunnerActions {
  install: (r: Runner) => void;
  pause: (r: Runner, paused: boolean) => void;
  code: (r: Runner) => void;
  remove: (r: Runner) => void;
}

// A machine of the workspace: how it is, and with Detalles, the rest.
export function RunnerRow({ r, actions }: { r: Runner; actions: RunnerActions }) {
  const now = useNow();
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const paused = r.paused.includes('dashboard');
  const program = r.state === 'connected' ? r.machine?.program : undefined;

  const details = (
    <div className="runner-open" data-runnerdetails={r.id}>
      <dl>
        <dt>Turnos</dt>
        <dd>{r.slots} a la vez</dd>
        {r.running.length ? (
          <>
            <dt>En curso</dt>
            <dd>{r.running.join(', ')}</dd>
          </>
        ) : null}
        {r.machine ? (
          <>
            <dt>Máquina</dt>
            <dd>
              {r.machine.cores} núcleos · {gb(r.machine.diskFreeBytes)} GB libres en disco
            </dd>
          </>
        ) : null}
        {r.paused.includes('machine') ? (
          <>
            <dt>Pausa</dt>
            <dd>
              Se puso desde la máquina y se quita ahí, con <code>scripts/runner.sh resume</code>
            </dd>
          </>
        ) : null}
      </dl>
      <div className="aj-ctl-row">
        {removing ? (
          <>
            <small>Su credencial deja de servir en el momento.</small>
            <button className="btn-s danger-solid" onClick={() => actions.remove(r)}>
              Quitar {r.name}
            </button>
            <button className="btn-s" onClick={() => setRemoving(false)}>
              Cancelar
            </button>
          </>
        ) : (
          <>
            {r.state === 'waiting' ? (
              <button className="btn-s" onClick={() => actions.code(r)}>
                Crear otro código
              </button>
            ) : (
              <button className="btn-s" onClick={() => actions.pause(r, !paused)}>
                {paused ? 'Reanudar' : 'Pausar'}
              </button>
            )}
            <button className="btn-s" onClick={() => setRemoving(true)}>
              Quitar
            </button>
          </>
        )}
      </div>
    </div>
  );

  return (
    <Row
      label={r.name}
      desc={<State r={r} now={now} />}
      ctl={
        <span className="aj-ctl-row">
          {program?.step === 'failed' ? (
            <button className="btn-s" onClick={() => actions.install(r)}>
              Volver a intentar
            </button>
          ) : null}
          <button className="btn-s" aria-expanded={open} aria-label={`Detalles de ${r.name}`} onClick={() => setOpen(!open)}>
            {open ? 'Ocultar' : 'Detalles'}
          </button>
        </span>
      }
      wide={
        open || (program && isGoing(program)) ? (
          <>
            {program && isGoing(program) ? <Bar p={program} /> : null}
            {open ? details : null}
          </>
        ) : undefined
      }
    />
  );
}

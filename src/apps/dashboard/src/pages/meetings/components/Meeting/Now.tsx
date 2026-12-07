import { ICON } from '@apps/dashboard/src/lib/icons.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import type { Detail } from '@apps/dashboard/src/pages/meetings/model.js';

export function Now({ d, onRun, retrying, onRetry }: { d: Detail; onRun: (runId: string) => void; retrying: boolean; onRetry: () => void }) {
  const running = d.runs.find((run) => run.state === 'running');
  if (d.status === 'pending' || d.status === 'reading') {
    // An adjustment the team asked for (#841): ronin proposes it all again.
    const adjusting = d.messages.at(-1)?.from === 'person';
    return (
      <div className="pd-now running">
        <div className="k">
          <Dot cls="live" />
          {` Ahora · ${d.status === 'reading' ? 'ronin la está leyendo' : 'en cola para ronin'}`}
        </div>
        <div className="t">
          {adjusting
            ? 'Ajusta lo propuesto con lo que le pidieron'
            : d.status === 'reading'
              ? 'Lee las notas contra los issues abiertos, Linear y el código'
              : 'Espera un lugar libre para leerla'}
        </div>
        {running ? (
          <>
            <div className="feed">{running.lastStep ? `▸ ${running.lastStep}` : 'Arrancando…'}</div>
            <div className="acts">
              <button className="btn-s" onClick={() => onRun(running.runId)}>
                Ver la corrida
              </button>
            </div>
          </>
        ) : (
          <div className="d">
            {adjusting
              ? 'Suele tardar unos minutos. Su respuesta aparece abajo, en «Ajustar con ronin».'
              : 'Suele tardar unos minutos. Al terminar, el equipo del repositorio recibe un correo si hay algo que revisar.'}
          </div>
        )}
      </div>
    );
  }
  if (d.status === 'failed') {
    const last = d.events.filter((e) => e.kind === 'failed').at(-1);
    return (
      <div className="pd-now failed">
        <div className="k">{ICON.crit} Ahora · falló la lectura</div>
        <div className="t">ronin no pudo leer las notas</div>
        {last && <div className="err">{last.error}</div>}
        <div className="acts">
          <button className="btn-s primary" disabled={retrying} onClick={onRetry}>
            {retrying ? 'Pidiendo…' : 'Leerla de nuevo'}
          </button>
        </div>
      </div>
    );
  }
  if (d.status === 'empty') {
    return (
      <div className="pd-now">
        <div className="k">{ICON.ok} Leída</div>
        <div className="t">No salió trabajo nuevo de esta reunión</div>
        <div className="d">ronin no propuso nada y no mandó correo. Lo que se habló está abajo, con el motivo.</div>
      </div>
    );
  }
  return null;
}

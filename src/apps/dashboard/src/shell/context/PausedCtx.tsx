import { short } from '@ui/time.js';
import type { Item } from '../state.js';

// A work a person paused (#973): who, since when and why, and what the pause does.
export function PausedCtx({ item }: { item: Item }) {
  const paused = item.paused;
  if (!paused) return null;
  const since = short(Date.now() - Date.parse(paused.at));

  return (
    <section>
      <h3>Pausado</h3>
      <dl className="kv">
        <dt>Por</dt>
        <dd>{paused.by ?? 'alguien del equipo'}</dd>
        <dt>Desde</dt>
        <dd>{since === 'recién' ? since : `hace ${since}`}</dd>
        {paused.reason ? (
          <>
            <dt>Motivo</dt>
            <dd>{paused.reason}</dd>
          </>
        ) : null}
      </dl>
      <p className="note">
        ronin no lanza nada de este trabajo: ni la siguiente slice ni la review interna. Lo que ya está abierto se puede revisar y mergear.{' '}
        {item.status === 'blocked' ? (
          <>
            Al reanudarlo, sigue bloqueado hasta <b>Destrabar</b>.
          </>
        ) : (
          <>
            Para seguir, <b>Reanudar</b>, arriba en la página.
          </>
        )}
      </p>
    </section>
  );
}

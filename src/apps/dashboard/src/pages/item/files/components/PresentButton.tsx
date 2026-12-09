import { making, type PresentationRow } from '../presentation.js';

// The toolbar's button (#479, light since #898 part 3): ask ronin to present
// the PR, how it's going, or show and hide what it presented.
export function PresentButton({
  row,
  open,
  canAsk,
  asking,
  afterReview,
  ask,
  toggle,
}: {
  row: PresentationRow | null;
  open: boolean;
  canAsk: boolean;
  asking: boolean;
  // ronin's PR, its internal review still to come: the presentation is asked for when it ends (#917).
  afterReview: boolean;
  ask(): void;
  toggle(): void;
}) {
  if (asking || making(row))
    return (
      <span className="tour-making m">
        <span className="dot live" aria-hidden="true" />
        {row?.status === 'running' ? 'ronin arma la presentación…' : 'Presentación pedida…'}
      </span>
    );

  if (row?.status === 'ready' && row.data)
    return (
      <button className={`btn-s tour-btn${open ? ' on' : ''}`} aria-pressed={open} onClick={toggle}>
        Presentación
      </button>
    );

  const failed = row?.status === 'failed';

  return (
    <>
      <button
        className="btn-s tour-btn"
        disabled={!canAsk}
        title={canAsk ? 'ronin resume el cambio y marca lo que merece atención' : 'Pedirla necesita el permiso de acciones en el repositorio'}
        onClick={ask}
      >
        {failed ? 'Volver a presentar' : 'Presentar'}
      </button>
      {!row && afterReview && (
        <span className="m" title="ronin la pide sola cuando termina la review interna, que corre con los checks en verde">
          Llega sola al terminar la review interna
        </span>
      )}
      {failed && (
        <span className="bad tour-fail" title={row.error ?? ''}>
          No se pudo presentar{row.error ? `: ${row.error}` : ''}
        </span>
      )}
    </>
  );
}

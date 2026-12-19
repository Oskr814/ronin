import { making, type PresentationRow } from '../presentation.js';

// The toolbar's button (#479, light since #898 part 3): ask ronin to present
// the PR, or how it's going. What it leaves are the findings underlined in
// the diff (#1149): once it's done for the head shown, there's nothing to say.
export function PresentButton({
  row,
  stale,
  canAsk,
  asking,
  afterReview,
  ask,
}: {
  row: PresentationRow | null;
  // Made for an earlier head.
  stale: boolean;
  canAsk: boolean;
  asking: boolean;
  // ronin's PR, its internal review still to come: the presentation is asked for when it ends (#917).
  afterReview: boolean;
  ask(again: boolean): void;
}) {
  if (asking || making(row))
    return (
      <span className="tour-making m">
        <span className="dot live" aria-hidden="true" />
        {row?.status === 'running' ? 'ronin arma la presentación…' : 'Presentación pedida…'}
      </span>
    );

  const ready = row?.status === 'ready' && Boolean(row.data);
  if (ready && !stale) return null;

  const failed = row?.status === 'failed';
  const again = failed || ready;

  return (
    <>
      <button
        className="btn-s tour-btn"
        disabled={!canAsk}
        title={
          !canAsk
            ? 'Pedirla necesita el permiso de acciones en el repositorio'
            : ready
              ? 'La presentación es de una versión anterior: ronin vuelve a marcar lo que merece atención'
              : 'ronin resume el cambio y marca lo que merece atención'
        }
        onClick={() => ask(ready)}
      >
        {again ? 'Volver a presentar' : 'Presentar'}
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

import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import { making, type PresentationRow } from '../presentation.js';

// What Archivos shows while ronin presents its PR (#479): ronin speaking in
// a balloon next to the lines (or in a column, the Panel mode), the walk on
// the left with the coverage, and above the diff whose words they are.

// The toolbar's button: present, or ask for it, or how it's going.
export function PresentButton({
  repo,
  row,
  stale,
  presenting,
  canAsk,
  asking,
  start,
  ask,
  stop,
}: {
  repo: string;
  row: PresentationRow | null;
  stale: boolean;
  presenting: boolean;
  canAsk: boolean;
  asking: boolean;
  start(): void;
  ask(): void;
  stop(): void;
}) {
  const w = useWords()(repo);
  if (presenting)
    return (
      <button className="btn-s tour-btn on" onClick={stop}>
        Salir de la presentación <kbd>Esc</kbd>
      </button>
    );
  if (asking || making(row))
    return (
      <span className="tour-making m">
        <span className="dot live" aria-hidden="true" />
        {row?.status === 'running' ? 'ronin arma la presentación…' : 'Presentación pedida…'}
      </span>
    );
  if (row?.status === 'ready' && row.data)
    return (
      <button
        className="btn-s primary tour-btn"
        title={stale ? `Es de una versión anterior ${w.change.of}` : 'Recorrer el cambio con ronin, parte por parte'}
        onClick={start}
      >
        Presentar{stale && <span className="tour-old"> · versión anterior</span>}
      </button>
    );
  const failed = row?.status === 'failed';
  return (
    <>
      <button
        className="btn-s tour-btn"
        disabled={!canAsk}
        title={canAsk ? 'ronin recorre el cambio parte por parte; tarda unos minutos' : 'Pedirla necesita el permiso de acciones en el repositorio'}
        onClick={ask}
      >
        {failed ? 'Volver a presentar' : 'Presentar'}
      </button>
      {failed && (
        <span className="bad tour-fail" title={row.error ?? ''}>
          No se pudo presentar{row.error ? `: ${row.error}` : ''}
        </span>
      )}
    </>
  );
}

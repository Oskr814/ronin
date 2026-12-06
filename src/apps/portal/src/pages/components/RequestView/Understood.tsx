import type { Detail } from '@apps/portal/src/api.js';
import { ComposerFrame } from '@apps/portal/src/components/Composer.js';

// The interview's summary, to confirm: send it to the team, or correct something while corrections are left.
export function Understood({
  d,
  error,
  sending,
  onCorrect,
  onOk,
}: {
  d: Detail;
  error: string | null;
  sending: boolean;
  onCorrect: () => void;
  onOk: () => void;
}) {
  return (
    <ComposerFrame error={error}>
      <div className="decide">
        <span>¿Lo entendí bien?</span>
        {d.interview.correctionsLeft > 0 && (
          <button className="btn" onClick={onCorrect}>
            Corregir algo
          </button>
        )}
        <button className="btn primary" disabled={sending} onClick={onOk}>
          {sending ? 'Enviando…' : 'Sí, enviarlo al equipo'}
        </button>
      </div>
      {d.interview.correctionsLeft === 0 && <p className="hint">No quedan correcciones: lo que falte, el equipo lo ve contigo.</p>}
    </ComposerFrame>
  );
}

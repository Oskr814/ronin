import type { ReactNode } from 'react';
import type { Detail } from '@apps/portal/src/api.js';
import { ComposerFrame } from '@apps/portal/src/components/Composer.js';
import { left } from '@apps/portal/src/lib/text.js';

// Under a prototype: approve it, turn it down (with an optional note), or
// write an adjustment while there are some left.
export function Decision({
  d,
  composer,
  onDecide,
}: {
  d: Detail;
  composer: (props: { placeholder: string; label: string; note?: string; above?: ReactNode }) => ReactNode;
  onDecide: (how: 'aprobar' | 'rechazar') => void;
}) {
  // A proposal in words only (#409) is decided on like a prototype.
  const bar = (
    <div className="decide">
      <span>¿Qué te parece {d.worded ? 'la propuesta' : 'el prototipo'}?</span>
      <button className="btn" onClick={() => onDecide('rechazar')}>
        No me sirve
      </button>
      <button className="btn primary" onClick={() => onDecide('aprobar')}>
        Aprobar
      </button>
    </div>
  );
  if (d.adjustmentsLeft === 0)
    return (
      <ComposerFrame>
        {bar}
        <p className="hint">No quedan ajustes para este pedido.</p>
      </ComposerFrame>
    );
  return composer({
    placeholder: d.worded ? '¿Qué le cambiarías? Escríbelo para ajustar la propuesta…' : '¿Qué le cambiarías? Escríbelo para otro prototipo…',
    label: 'Pedir ajuste',
    note: `${left(d.adjustmentsLeft, 'ajuste', 'ajustes')} · puedes adjuntar capturas`,
    above: bar,
  });
}

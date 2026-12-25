import { useEffect } from 'react';
import { startAnyway } from './order-api.js';
import { OrderMap } from './OrderMap.js';
import { shapeText, type ProjectPage } from './model.js';

// The order, with why each one waits: whoever knows better starts one without waiting.
export function OrderDialog({ p, can, onClose, onRead }: { p: ProjectPage; can: boolean; onClose: () => void; onRead: () => void }) {
  const mine = p.issues.filter((i) => p.order?.items.includes(i.item));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  return (
    <div
      className="scrim"
      onClick={(e) => {
        if ((e.target as HTMLElement).classList.contains('scrim')) onClose();
      }}
    >
      <div className="dlg dg-epic" role="dialog" aria-modal="true" aria-labelledby="ord-t">
        <h2 id="ord-t">Orden</h2>
        <p className="help">{shapeText(mine, p.slots)}. Cada uno empieza cuando se mergea lo que necesita.</p>
        <OrderMap p={p} issues={mine} onFree={can ? (i) => void startAnyway(p.id, [i.item]).then(onRead) : undefined} />
        <div className="foot-d">
          <button className="btn-s" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}

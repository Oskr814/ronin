import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useSession, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { orderAgain, startAnyway } from './order-api.js';
import { OrderDialog } from './OrderDialog.js';
import { counted, shapeText, type ProjectPage } from './model.js';

// The order of what was delegated together, over the table: while it's
// worked out, once it's known, or when it couldn't be, for a person to say
// how to go on.
export function OrderNotice({ p, onRead }: { p: ProjectPage; onRead: () => void }) {
  const w = useWords()(p.repo);
  const can = useSession().can(p.repo, 'acciones');
  const [open, setOpen] = useState(false);
  const order = p.order;
  if (!order) return null;
  const mine = p.issues.filter((i) => order.items.includes(i.item));

  if (order.state === 'ordering')
    return (
      <div className="onote" role="status">
        <span className="dot live" />
        <div>
          Revisando el orden de {counted(mine.length, w.issue)}
          <small>El orden aparece aquí cuando esté listo. Mientras tanto no empieza ninguno.</small>
        </div>
      </div>
    );
  if (order.state === 'failed')
    return (
      <div className="onote" role="status">
        <span className="dot crit" />
        <div>
          No se pudo revisar el orden
          <small>{counted(mine.length, w.issue)} sin empezar.</small>
        </div>
        {can ? (
          <div className="b">
            <button className="btn-s primary" onClick={() => void orderAgain(p.id).then(onRead)}>
              Volver a intentar
            </button>
            <button className="btn-s" onClick={() => void startAnyway(p.id, order.items).then(onRead)}>
              Empezar sin orden
            </button>
          </div>
        ) : null}
      </div>
    );
  const waiting = mine.some((i) => i.now === 'waiting');

  return (
    <div className="onote" role="status">
      <div>
        {shapeText(mine, p.slots)}
        {waiting ? <small>Cada uno empieza cuando se mergea lo que necesita.</small> : null}
      </div>
      {waiting ? (
        <button className="btn-s" onClick={() => setOpen(true)}>
          Ver el orden
        </button>
      ) : null}
      {open && createPortal(<OrderDialog p={p} can={can} onClose={() => setOpen(false)} onRead={onRead} />, document.body)}
    </div>
  );
}

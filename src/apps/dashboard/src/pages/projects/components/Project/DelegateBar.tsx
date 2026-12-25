import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import { DelegateDialog } from './DelegateDialog.js';
import { counted, startsText, type PageIssue, type ProjectPage } from './model.js';

// What's marked, at the foot while there's something: the same bar that
// approves what a meeting proposes.
const MANY = 10;

export function DelegateBar({
  p,
  chosen,
  onMark,
  onRead,
}: {
  p: ProjectPage;
  chosen: PageIssue[];
  onMark: (items: ReadonlySet<string>) => void;
  onRead: () => void;
}) {
  const w = useWords()(p.repo);
  const [open, setOpen] = useState(false);
  const n = chosen.length;

  return (
    <div className="reu-approve mk-bar" role="region" aria-label="Lo marcado">
      <div className="sum" aria-live="polite">
        <b>
          {n} {n === 1 ? 'marcado' : 'marcados'}
        </b>
        <small>{n > MANY ? `Son ${counted(n, w.change)} para revisar: conviene ir por tandas.` : `${startsText(n, p.slots)}.`}</small>
      </div>
      <button className="btn-s primary" onClick={() => setOpen(true)}>
        Delegar {counted(n, w.issue)}
      </button>
      <button className="btn-s" onClick={() => onMark(new Set())}>
        Quitar marcas
      </button>
      {open && createPortal(<DelegateDialog p={p} asked={chosen} onClose={() => setOpen(false)} onMark={onMark} onRead={onRead} />, document.body)}
    </div>
  );
}

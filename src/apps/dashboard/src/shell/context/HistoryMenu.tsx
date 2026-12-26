import type { ReactNode } from 'react';
import type { usePopup } from '@apps/dashboard/src/lib/popup.js';

// The conversations' menu, behind the clock of the chat's buttons: first,
// starting another, which leaves the rest going; under it, each one with
// how it stands. Plain: its state is read, without colours.
export function HistoryMenu({
  pop,
  title,
  add,
  started,
  onAdd,
  children,
}: {
  pop: ReturnType<typeof usePopup<HTMLDivElement>>;
  title: string;
  // What starting another says.
  add: string;
  // The one on screen has something: another can be started.
  started: boolean;
  onAdd: () => void;
  children: ReactNode;
}) {
  return (
    <div className="ctx-hist" ref={pop.ref}>
      <button type="button" title={title} aria-label={title} aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5M12 7v5l3 2" />
        </svg>
      </button>
      {pop.open && (
        <div className="cpop cmenu ctx-hist-l" role="menu" aria-label={title}>
          <button
            type="button"
            role="menuitem"
            className="add"
            disabled={!started}
            onClick={() => {
              pop.toggle();
              onAdd();
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            {add}
          </button>
          <h5>{title}</h5>
          {children}
        </div>
      )}
    </div>
  );
}

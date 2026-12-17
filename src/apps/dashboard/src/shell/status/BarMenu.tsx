import type { ReactNode } from 'react';
import { usePopup } from '@apps/dashboard/src/lib/popup.js';

// What the status bar says in a word, with its detail in a dropdown over it.
export function BarMenu({ label, name, children }: { label: ReactNode; name: string; children: ReactNode }) {
  const { open, toggle, ref } = usePopup<HTMLSpanElement>();

  return (
    <span className="bar-m" ref={ref}>
      <button aria-haspopup="dialog" aria-expanded={open} title={name} onClick={toggle}>
        {label} ▴
      </button>
      {open && (
        <div className="menu info" role="dialog" aria-label={name}>
          {children}
        </div>
      )}
    </span>
  );
}

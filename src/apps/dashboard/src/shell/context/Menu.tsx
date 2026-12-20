import type { ReactNode } from 'react';
import { usePopup } from '@apps/dashboard/src/lib/popup.js';

// A button of the line under the box, with its menu above it.
export function Menu({ label, title, button, children }: { label: string; title: string; button: ReactNode; children: (close: () => void) => ReactNode }) {
  const pop = usePopup<HTMLSpanElement>();

  return (
    <span className="cmeta-m" ref={pop.ref}>
      <button type="button" className="cmi cbtn" title={title} aria-label={label} aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        {button}
      </button>
      {pop.open && children(pop.toggle)}
    </span>
  );
}

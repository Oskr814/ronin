import { useState, type ReactNode } from 'react';
import { usePopup } from '@apps/dashboard/src/lib/popup.js';

// As wide as the stylesheet's .menu: with less room to its right, it opens to the left.
const MENU_WIDTH = 340;

// A chip of the head's state with its detail in a dropdown. With `href`,
// the chip is the link and ▾ opens the detail; without it, the whole chip
// does. `name` says what the dropdown has.
export function ChipMenu({ cls, label, name, href, children }: { cls: string; label: string; name: string; href?: string; children: ReactNode }) {
  const { open, toggle, ref } = usePopup<HTMLSpanElement>();
  const [toLeft, setToLeft] = useState(false);
  const onToggle = () => {
    const left = ref.current?.getBoundingClientRect().left ?? 0;
    setToLeft(left + MENU_WIDTH > document.documentElement.clientWidth);
    toggle();
  };

  return (
    <span className="chip-m" ref={ref}>
      {href ? (
        <span className={`chip ${cls}`}>
          <a href={href} target="_blank" rel="noopener">
            {label} ↗
          </a>
          <button aria-haspopup="dialog" aria-expanded={open} aria-label={name} title={name} onClick={onToggle}>
            ▾
          </button>
        </span>
      ) : (
        <button className={`chip ${cls} goped`} aria-haspopup="dialog" aria-expanded={open} title={name} onClick={onToggle}>
          {label} ▾
        </button>
      )}
      {open && (
        <div className={`menu info${toLeft ? '' : ' start'}`} role="dialog" aria-label={name}>
          {children}
        </div>
      )}
    </span>
  );
}

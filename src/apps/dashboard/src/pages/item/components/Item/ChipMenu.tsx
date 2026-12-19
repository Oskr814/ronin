import { useState, type ReactNode } from 'react';
import { usePopup } from '@apps/dashboard/src/lib/popup.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';

// As wide as the stylesheet's .menu: with less room to its right, it opens to the left.
const MENU_WIDTH = 340;

// A chip of the head's state with its detail in a dropdown. With `href`,
// the chip is the link and ▾ opens the detail; without it, the whole chip
// does. `name` says what the dropdown has.
// `live`: something is under way, and the chip spins (the preview coming up).
// `panel`: the dropdown's own class, and its width when it's wider than a menu (the preview's, #1082).
export function ChipMenu({
  id,
  cls,
  label,
  name,
  href,
  live,
  panel,
  children,
}: {
  id?: string;
  cls: string;
  label: string;
  name: string;
  href?: string;
  live?: boolean;
  panel?: { className: string; width: number };
  children: ReactNode;
}) {
  const { open, toggle, ref } = usePopup<HTMLSpanElement>();
  const [toLeft, setToLeft] = useState(false);
  const onToggle = () => {
    const left = ref.current?.getBoundingClientRect().left ?? 0;
    setToLeft(left + (panel?.width ?? MENU_WIDTH) > document.documentElement.clientWidth);
    toggle();
  };

  return (
    <span className="chip-m" id={id} ref={ref}>
      {href ? (
        <span className={`chip ${cls}`}>
          {live && <Dot cls="live" />}
          <a href={href} target="_blank" rel="noopener">
            {label} ↗
          </a>
          <button aria-haspopup="dialog" aria-expanded={open} aria-label={name} title={name} onClick={onToggle}>
            ▾
          </button>
        </span>
      ) : (
        <button className={`chip ${cls} goped`} aria-haspopup="dialog" aria-expanded={open} title={name} onClick={onToggle}>
          {live && <Dot cls="live" />}
          {label} ▾
        </button>
      )}
      {open && (
        <div className={`menu info${toLeft ? '' : ' start'}${panel ? ` ${panel.className}` : ''}`} role="dialog" aria-label={name}>
          {children}
        </div>
      )}
    </span>
  );
}

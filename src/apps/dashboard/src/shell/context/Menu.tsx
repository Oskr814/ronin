import { useEffect, type ReactNode } from 'react';
import { usePopup } from '@apps/dashboard/src/lib/popup.js';

// A button of the line under the box, with its menu above it. `shows`: each
// time it goes up, the page opens the menu itself (#1354).
export function Menu({
  label,
  title,
  button,
  shows = 0,
  children,
}: {
  label: string;
  title: string;
  button: ReactNode;
  shows?: number;
  children: (close: () => void) => ReactNode;
}) {
  const pop = usePopup<HTMLSpanElement>();
  const { show } = pop;
  useEffect(() => {
    if (shows > 0) show();
    // Only when it goes up: `show` is new on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shows]);

  return (
    <span className="cmeta-m" ref={pop.ref}>
      <button type="button" className="cmi cbtn" title={title} aria-label={label} aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        {button}
      </button>
      {pop.open && children(pop.toggle)}
    </span>
  );
}

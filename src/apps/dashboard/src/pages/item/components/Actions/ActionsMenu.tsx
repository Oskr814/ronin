import type { HeadAction } from '../Head/next.js';

// The item's actions (#85): each one a command that exists on GitHub,
// commented as whoever is logged in (#93), the same comment they'd write
// there. The menu opens with M; in it a digit picks one, j/k or the arrows
// move, Enter asks for it. With a single one left, its button instead.

export function ActionsMenu({
  actions,
  open,
  setOpen,
  pick,
}: {
  actions: HeadAction[];
  open: boolean;
  setOpen: (open: boolean) => void;
  pick: (action: HeadAction) => void;
}) {
  const ask = (action: HeadAction) => (e: React.MouseEvent) => {
    e.stopPropagation();
    pick(action);
  };
  if (!actions.length) return null;

  if (actions.length === 1) {
    const [only] = actions;

    return (
      <button className="btn-s" data-action={only!.id} title={only!.help} onClick={ask(only!)}>
        {only!.label}
      </button>
    );
  }

  return (
    <div className="actions">
      <button
        className="btn-s"
        id="act"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Acciones (M)"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        Acciones <kbd>M</kbd> ▾
      </button>
      {open && (
        <div className="menu" role="menu">
          {actions.map((a, i) => (
            <button key={a.id} role="menuitem" data-action={a.id} className={a.danger ? 'danger' : ''} onClick={ask(a)}>
              <b>
                {i < 9 && (
                  <>
                    <kbd>{i + 1}</kbd>{' '}
                  </>
                )}
                {a.label}
              </b>
              {a.command && <span className="k">{a.command}</span>}
              <small>{a.help}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// The menu's keys while it's open. True when the key was its.
export function menuKey(event: KeyboardEvent, pick: (id: string) => void, toggle: () => void): boolean {
  const all = [...document.querySelectorAll<HTMLButtonElement>('.menu [data-action]')];
  if (!all.length) return false;
  if (/^[1-9]$/.test(event.key) && all[Number(event.key) - 1]) {
    event.preventDefault();
    pick(all[Number(event.key) - 1].dataset.action!);
    return true;
  }
  const step = ({ j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 } as Record<string, number>)[event.key];
  if (step) {
    event.preventDefault();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[at < 0 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length].focus();
    return true;
  }
  if (event.key.toLowerCase() === 'm') {
    event.preventDefault();
    toggle();
    return true;
  }
  return false;
}

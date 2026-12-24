import { usePopup } from './popup.js';

// The Acciones menu of a page's section or a row: what doesn't fit next to
// its primary button, since a view shows two at most (AGENTS.md, «Los
// botones»). With a single one left, its button instead of a menu.

export interface MoreAction {
  id: string;
  label: string;
  help?: string;
  hint?: string;
  // Ends or removes something: last, apart and in red.
  danger?: boolean;
  disabled?: boolean;
  title?: string;
  onPick: () => void;
}

// What ends or removes something goes last.
export const dangerLast = <T extends { danger?: boolean }>(items: T[]): T[] => [...items.filter((i) => !i.danger), ...items.filter((i) => i.danger)];

export function MoreActions({ items, start, name }: { items: MoreAction[]; start?: boolean; name?: string }) {
  const { open, toggle, ref } = usePopup<HTMLSpanElement>();
  if (!items.length) return null;

  if (items.length === 1) {
    const [only] = items;

    return (
      <button type="button" className="btn-s" data-more={only!.id} disabled={only!.disabled} title={only!.title} onClick={only!.onPick}>
        {only!.label}
      </button>
    );
  }

  const ordered = dangerLast(items);

  return (
    <span className="actions" ref={ref}>
      <button type="button" className="btn-s" aria-haspopup="menu" aria-expanded={open} aria-label={name ? `Acciones de ${name}` : undefined} onClick={toggle}>
        Acciones ▾
      </button>
      {open && (
        <div className={`menu${start ? ' start' : ''}`} role="menu">
          {ordered.map((a) => (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              className={a.danger ? 'danger' : ''}
              data-more={a.id}
              disabled={a.disabled}
              title={a.title}
              onClick={(e) => {
                e.stopPropagation();
                toggle();
                a.onPick();
              }}
            >
              <b>{a.label}</b>
              {a.hint && <span className="k">{a.hint}</span>}
              {a.help && <small>{a.help}</small>}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

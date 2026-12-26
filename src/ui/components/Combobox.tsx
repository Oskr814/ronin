import { useEffect, useRef, useState, type RefObject } from 'react';

// One of a long list, found by typing (#1040): a text field with a list of
// its own under it, the same in every browser (a <datalist> is drawn by
// each its own way). Focused, the whole list, the one written first; typed
// into, what matches. ↑ ↓ move, Enter picks, Escape closes it (a second
// one, the dialog). The pointer and the keys move the same highlight.

export interface ComboOption {
  value: string;
  // Under it, small.
  detail?: string;
  // What else typing finds it by.
  keywords?: string;
}

export function Combobox({
  id,
  options,
  value,
  onChange,
  inputRef,
  empty = 'Nada coincide.',
  hint,
}: {
  id: string;
  options: ComboOption[];
  value: string;
  onChange: (value: string) => void;
  inputRef?: RefObject<HTMLInputElement | null>;
  empty?: string;
  // Under the options until something is typed: that there are more to find.
  hint?: string;
}) {
  const [open, setOpen] = useState(false);
  // What filters the list: what was typed, nothing right after focusing.
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const shown = matching(options, query);
  const at = Math.min(active, Math.max(shown.length - 1, 0));

  // The highlight the keys moved stays in sight, scrolling the list alone:
  // scrollIntoView would scroll the page under the dialog too.
  const [moved, setMoved] = useState(0);
  useEffect(() => {
    const box = list.current;
    const on = box?.querySelector<HTMLElement>('.on');
    if (!box || !on) return;
    if (on.offsetTop < box.scrollTop) box.scrollTop = on.offsetTop;
    else if (on.offsetTop + on.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = on.offsetTop + on.offsetHeight - box.clientHeight;
  }, [moved, open]);

  const show = () => {
    setQuery('');
    setActive(
      Math.max(
        options.findIndex((o) => o.value === value),
        0,
      ),
    );
    setOpen(true);
  };
  const pick = (option: ComboOption) => {
    onChange(option.value);
    setOpen(false);
  };

  return (
    <div className="combo">
      <input
        id={id}
        ref={inputRef}
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onFocus={(e) => {
          e.currentTarget.select();
          show();
        }}
        // Already focused (after picking one), a click opens it again, ready to write over.
        onClick={(e) => {
          if (open) return;
          e.currentTarget.select();
          show();
        }}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          onChange(e.target.value);
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (!open) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') show();
            return;
          }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(shown.length, 1));
            setMoved((n) => n + 1);
          } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && shown[at]) {
            e.preventDefault();
            pick(shown[at]);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {open && (
        <div className="combo-list" id={`${id}-list`} role="listbox" ref={list}>
          {shown.length ? (
            shown.map((o, i) => (
              <div
                key={o.value}
                className={`opt${i === at ? ' on' : ''}`}
                role="option"
                aria-selected={i === at}
                onMouseMove={() => i !== at && setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(o);
                }}
              >
                <code>{o.value}</code>
                {o.detail && <small>{o.detail}</small>}
              </div>
            ))
          ) : (
            <p className="m">{empty}</p>
          )}
          {hint && !query.trim() && <p className="m">{hint}</p>}
        </div>
      )}
    </div>
  );
}

// The options with what was typed in their value, detail or keywords.
export function matching(options: ComboOption[], query: string): ComboOption[] {
  const raw = query.trim().toLowerCase();
  if (!raw) return options;

  return options.filter((o) => `${o.value} ${o.detail ?? ''} ${o.keywords ?? ''}`.toLowerCase().includes(raw));
}

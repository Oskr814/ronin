import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CardBody, CardPlace } from './CardBody.js';
import { isDone, isPending, KIND_NAME, type Finding } from './model.js';
import { positionOf } from './step.js';
import { usePhone } from './usePhone.js';

// A finding's card (#1149, part 2), as an editor's hover: over its
// underline, or with the focus on it, it opens next to it and stays while
// the mouse goes to it. n and p open it pinned; Escape or a click outside
// close it. On a phone it's a sheet at the foot, with its own ✕.

export interface PopHandle {
  pin(id: string): void;
  // Whether there was one open to close.
  close(): boolean;
  current(): string | null;
}

interface Props {
  findings: Finding[];
  // The findings in the diff's order: ‹ n/N › counts those still to resolve.
  order: Finding[];
  // The marks of the answer looked at (#1149, part 5): what ‹ n/N › counts on one of them.
  marks?: Finding[];
  stepMark?: (dir: 1 | -1) => void;
  canResolve: boolean;
  step(dir: 1 | -1): void;
  toggle(f: Finding, resolve: boolean): void;
  // Agregar al chat (part 3): none for who can't write in it.
  chat?: (f: Finding) => void;
}

const SHOW_MS = 180;
const HIDE_MS = 300;

const PREV = (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M10 3.5 5.5 8l4.5 4.5" />
  </svg>
);
const NEXT = (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M6 3.5 10.5 8 6 12.5" />
  </svg>
);
// The chat's balloon.
const CHAT = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 5h16v11H9l-5 4z" />
  </svg>
);
const CHECK = (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M3 8.5 6.5 12 13 4.5" />
  </svg>
);
const CLOSE = (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

const markOf = (id: string) => document.getElementById(`fx-${id}`);

export const FindingPopover = forwardRef<PopHandle, Props>(function FindingPopover(
  { findings, order, marks = [], stepMark, canResolve, step, toggle, chat },
  ref,
) {
  const [shown, setShown] = useState<{ id: string; pinned: boolean } | null>(null);
  const phone = usePhone();
  const box = useRef<HTMLDivElement>(null);
  const timers = useRef({ show: 0, hide: 0 });
  const live = useRef(shown);
  live.current = shown;
  const finding = shown ? findings.find((f) => f.id === shown.id) : undefined;

  const clear = () => {
    clearTimeout(timers.current.show);
    clearTimeout(timers.current.hide);
  };
  const hide = useCallback((force: boolean) => {
    clear();
    if (live.current?.pinned && !force) return;

    setShown(null);
  }, []);

  useImperativeHandle(ref, () => ({
    pin(id) {
      clear();
      setShown({ id, pinned: true });
    },
    close() {
      if (!live.current) return false;

      hide(true);

      return true;
    },
    current: () => live.current?.id ?? null,
  }));

  // Over an underline or on it with the keyboard: the card, a moment later; away from both, it goes.
  useEffect(() => {
    const markAt = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>('.fx[data-fx]') : null);
    const leave = () => {
      if (live.current?.pinned) return;

      clearTimeout(timers.current.hide);
      timers.current.hide = window.setTimeout(() => {
        if (!box.current?.matches(':hover') && !document.querySelector('.fx:hover')) hide(false);
      }, HIDE_MS);
    };
    const over = (e: MouseEvent) => {
      const m = markAt(e.target);
      if (!m) return;

      clearTimeout(timers.current.hide);
      const id = m.dataset.fx!;
      const now = live.current;
      if (now?.id === id || (now?.pinned && now.id !== id)) return;

      clearTimeout(timers.current.show);
      timers.current.show = window.setTimeout(() => setShown({ id, pinned: false }), SHOW_MS);
    };
    const out = (e: MouseEvent) => {
      const m = markAt(e.target);
      if (!m || (e.relatedTarget instanceof Node && m.contains(e.relatedTarget))) return;

      clearTimeout(timers.current.show);
      leave();
    };
    const focusIn = (e: FocusEvent) => {
      const m = markAt(e.target);
      if (m && live.current?.id !== m.dataset.fx) setShown({ id: m.dataset.fx!, pinned: false });
    };
    const focusOut = (e: FocusEvent) => {
      const m = markAt(e.target);
      if (!m || live.current?.pinned) return;
      if (e.relatedTarget instanceof Node && box.current?.contains(e.relatedTarget)) return;
      if (!m.matches(':hover')) hide(false);
    };
    const down = (e: MouseEvent) => {
      if (!live.current || (e.target instanceof Element && e.target.closest('.fxpop, .fx, .fxrail'))) return;

      hide(true);
    };
    document.addEventListener('mouseover', over);
    document.addEventListener('mouseout', out);
    document.addEventListener('focusin', focusIn);
    document.addEventListener('focusout', focusOut);
    document.addEventListener('mousedown', down);

    return () => {
      clear();
      document.removeEventListener('mouseover', over);
      document.removeEventListener('mouseout', out);
      document.removeEventListener('focusin', focusIn);
      document.removeEventListener('focusout', focusOut);
      document.removeEventListener('mousedown', down);
    };
  }, [hide]);

  // Next to its underline: under it, or over it if there's no room; inside the diffs. Hidden while it's out of view.
  const place = useCallback(() => {
    const el = box.current;
    const id = live.current?.id;
    const list = document.getElementById('fdiffs');
    if (!el || !id || !list) return;

    for (const m of document.querySelectorAll('.fx.cur')) if (m.id !== `fx-${id}`) m.classList.remove('cur');
    const node = markOf(id);
    if (!node) {
      el.style.visibility = 'hidden';
      return;
    }

    node.classList.add('cur');
    if (phone) {
      el.style.visibility = el.style.left = el.style.top = '';
      return;
    }

    const area = list.getBoundingClientRect();
    const top = area.top + (parseFloat(list.style.getPropertyValue('--ftool-h')) || 0);
    const r = node.getBoundingClientRect();
    el.style.visibility = r.bottom < top || r.top > area.bottom ? 'hidden' : 'visible';
    const below = r.bottom + 4;
    const y = below + el.offsetHeight > area.bottom - 8 && r.top - el.offsetHeight - 4 > top ? r.top - el.offsetHeight - 4 : below;
    el.style.left = `${Math.round(Math.max(area.left + 8, Math.min(r.left, area.right - el.offsetWidth - 16)))}px`;
    el.style.top = `${Math.round(y)}px`;
  }, [phone]);

  useLayoutEffect(() => {
    if (!shown) {
      for (const m of document.querySelectorAll('.fx.cur')) m.classList.remove('cur');
      return;
    }

    place();
    // A jump scrolls for a few frames while the cards take their height: it follows.
    const list = document.getElementById('fdiffs');
    const again = () => requestAnimationFrame(place);
    list?.addEventListener('scroll', again, { passive: true });
    window.addEventListener('resize', again);
    const frame = requestAnimationFrame(place);

    return () => {
      cancelAnimationFrame(frame);
      list?.removeEventListener('scroll', again);
      window.removeEventListener('resize', again);
    };
  });

  // On a phone, the code it's about stays in view over the sheet: the page scrolls there, not the diffs.
  const id = finding?.id;
  useEffect(() => {
    const el = box.current;
    const node = id ? markOf(id) : null;
    if (!phone || !el || !node) return;

    const under = node.getBoundingClientRect().bottom + 24 - el.getBoundingClientRect().top;
    if (under > 0) window.scrollBy(0, under);
  }, [phone, id]);

  if (!shown || !finding) return null;

  const done = isDone(finding);
  const mark = finding.kind === 'covered';
  const label = done ? 'Volver a abrir' : 'Resolver';
  // Among those still to resolve, the ones n and p go to: a resolved one has no place, and its arrows go to the next.
  const left = order.filter(isPending);
  const pos = mark ? positionOf(marks, finding.id) : positionOf(left, finding.id);
  const nav = mark ? marks.length > 1 && pos !== '' : left.length > 0;
  const go = mark ? (dir: 1 | -1) => stepMark?.(dir) : step;
  const what = mark ? 'Marca' : 'Hallazgo';

  return createPortal(
    <div
      ref={box}
      className={`fxpop fxk-${finding.kind}${shown.pinned ? ' pinned' : ''}`}
      role="dialog"
      aria-label={`Hallazgo, ${KIND_NAME[finding.kind]}`}
      onMouseEnter={() => clearTimeout(timers.current.hide)}
      onMouseLeave={() => {
        if (shown.pinned) return;

        timers.current.hide = window.setTimeout(() => {
          if (!document.querySelector('.fx:hover')) hide(false);
        }, HIDE_MS);
      }}
    >
      {phone && (
        <div className="fxp-head">
          <CardPlace finding={finding} />
          <button type="button" className="fxp-ic" aria-label="Cerrar" onClick={() => hide(true)}>
            {CLOSE}
          </button>
        </div>
      )}
      <div className="fxp-acts">
        {nav && (
          <span className="fxp-nav">
            <button type="button" className="fxp-ic" aria-label={`${what} anterior`} onClick={() => go(-1)}>
              {PREV}
            </button>
            {pos && <span className="fxp-pos">{pos}</span>}
            <button type="button" className="fxp-ic" aria-label={`${what} siguiente`} onClick={() => go(1)}>
              {NEXT}
            </button>
          </span>
        )}
        {chat && (
          <button
            type="button"
            className="fxp-ic fxp-chat"
            aria-label="Agregar al chat"
            data-tip="Agregar al chat"
            onClick={() => {
              hide(true);
              chat(finding);
            }}
          >
            {CHAT}
          </button>
        )}
        {!mark && canResolve && (
          <button
            type="button"
            className={`fxp-ic fxp-rev${done ? ' on' : ''}`}
            aria-pressed={done}
            aria-label={label}
            data-tip={label}
            onClick={() => toggle(finding, !done)}
          >
            {CHECK}
            {phone && label}
          </button>
        )}
      </div>
      <CardBody finding={finding} place={!phone} />
    </div>,
    document.body,
  );
});

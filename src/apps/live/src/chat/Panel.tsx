import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { fromParent, toParent, type Layout, type Pick } from '../frame.js';
import { isHideShortcut } from '../keys.js';

// What every chat over a page shares (a live preview's, #1084; a spec's
// prototype's, #931): the panel with its head, the pill it minimizes to,
// the button that points at an element, and what the page around says.

export function Panel({
  title,
  sub,
  link,
  onLayout,
  children,
}: {
  title: string;
  sub: string;
  // Before the panel's own buttons: where else the conversation is.
  link?: ReactNode;
  onLayout: (change: (layout: Layout) => Layout) => void;
  children: ReactNode;
}) {
  return (
    <div className="pn lc">
      <div className="hd">
        <span className="seal">浪人</span>
        <div className="tt">
          <b>{title}</b>
          <span>{sub}</span>
        </div>
        {link}
        <button
          type="button"
          className="ib"
          title="Pasar al otro lado"
          aria-label="Pasar al otro lado"
          onClick={() => onLayout((l) => ({ ...l, left: !l.left }))}
        >
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M9 4v16" />
          </svg>
        </button>
        <button type="button" className="ib" title="Minimizar" aria-label="Minimizar" onClick={() => onLayout((l) => ({ ...l, open: false }))}>
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 12h14" />
          </svg>
        </button>
      </div>
      {children}
    </div>
  );
}

// Minimized: only ronin's seal, with a spinner on it while ronin works, and what waits for the person.
export function Pill({ say, working, count = 0, onOpen }: { say: string; working: boolean; count?: number; onOpen: () => void }) {
  return (
    <button type="button" className="pill" title={`${say} · Alt+Shift+R lo oculta`} aria-label={say} onClick={onOpen}>
      <span className="seal">浪人</span>
      {working ? <span className="dot live" /> : count > 0 && <span className="bd">{count}</span>}
    </button>
  );
}

export function PickButton({ picking, onPick }: { picking: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      className="cv-icon"
      aria-pressed={picking}
      title="Elegir un elemento de la página (E)"
      aria-label="Elegir un elemento de la página"
      onClick={onPick}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 4l7 17 2.5-7.5L21 11z" />
      </svg>
    </button>
  );
}

// The element pointed at, in the box, until the message goes.
export function Picked({ pick, onUnpick }: { pick: Pick; onUnpick: () => void }) {
  return (
    <div className="refs crefs">
      <span className="ref preview" title={[pick.component, pick.file].filter(Boolean).join(' · ')}>
        <span>{pick.label}</span>
        <button type="button" aria-label={`Quitar ${pick.label}`} onClick={onUnpick}>
          ×
        </button>
      </span>
    </div>
  );
}

// What the page around says (public/loader.js), and the keys the chat hears itself.
export function useFrame(p: {
  writes: boolean;
  picking: boolean;
  togglePick: () => void;
  setPage?: (page: string) => void;
  setPicking: (picking: boolean) => void;
  setPicked: (pick: Pick) => void;
  open: () => void;
}) {
  const latest = useRef(p);
  useLayoutEffect(() => {
    latest.current = p;
  });
  useEffect(() => {
    const stop = fromParent((data) => {
      const now = latest.current;
      if (data.type === 'picked' && data.pick) {
        now.setPicked(data.pick);
        now.setPicking(false);
        now.open();
      } else if (data.type === 'pick-cancel') now.setPicking(false);
      else if (data.type === 'page' && data.page) now.setPage?.(data.page);
      else if (data.type === 'toggle-pick' && now.writes) now.togglePick();
    });
    const keys = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement;
      if (isHideShortcut(event)) {
        // The page around hides the frame; from here, it only hears it.
        event.preventDefault();
        toParent({ type: 'toggle-hidden' });
        return;
      }
      if (event.key === 'Escape' && latest.current.picking) latest.current.togglePick();
      if (/INPUT|TEXTAREA|SELECT/.test(el.tagName)) return;
      if (event.key.toLowerCase() === 'e' && latest.current.writes) latest.current.togglePick();
    };
    document.addEventListener('keydown', keys);

    return () => {
      stop();
      document.removeEventListener('keydown', keys);
    };
  }, []);
}

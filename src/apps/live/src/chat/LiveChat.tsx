import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fromParent, keptLayout, showLayout, toParent, type Layout, type Pick } from '../frame.js';
import { isHideShortcut } from '../text.js';
import { readChat, type LiveChatView } from './api.js';
import { LiveBox } from './LiveBox.js';
import { LiveThread } from './LiveThread.js';

// The chat of a live preview (#752, #1084), in an iframe over the preview:
// the conversation of its issue and PR, the same one the dashboard's column
// shows, drawn with the conversation's components (ui/components/conversation).
// It reads it every 2 s; ronin's answer shows its steps while it works, and
// its text as far as the answer kept it (every 2 s, #1121).

const READ_MS = 2_000;
const LAYOUT = 'ronin-live-layout:/__ronin/api';

export function LiveChat() {
  const [view, setView] = useState<LiveChatView | null>(null);
  const [lost, setLost] = useState(false);
  const [layout, setLayout] = useState<Layout>(() => keptLayout(LAYOUT) ?? { open: false, left: false });
  const [page, setPage] = useState('');
  const [picked, setPicked] = useState<Pick | null>(null);
  const [picking, setPicking] = useState(false);

  const read = useCallback(async () => {
    try {
      setView(await readChat());
      setLost(false);
    } catch {
      setLost(true);
    }
  }, []);
  useEffect(() => {
    void read();
    const timer = setInterval(() => void read(), READ_MS);

    return () => clearInterval(timer);
  }, [read]);
  useLayoutEffect(() => showLayout(LAYOUT, layout), [layout]);

  const writes = Boolean(view?.canWrite);
  const togglePick = () => {
    toParent({ type: picking ? 'pick-stop' : 'pick-start' });
    setPicking(!picking);
  };
  useFrame({ writes, picking, togglePick, setPage, setPicking, setPicked, open: () => setLayout((l) => ({ ...l, open: true })) });

  if (!layout.open || !view) return <Pill view={view} onOpen={() => setLayout((l) => ({ ...l, open: true }))} />;

  const number = view.live.item.split('#').at(-1);

  return (
    <div className="pn lc">
      <div className="hd">
        <span className="seal">浪人</span>
        <div className="tt">
          <b>{view.title ?? 'Chat con ronin'}</b>
          <span>
            #{number}
            {view.branch ? ` · ${view.branch}` : ''}
            {view.canWrite ? '' : ' · solo lectura'}
          </span>
        </div>
        {view.live.dashboard && (
          <a className="ib" href={view.live.dashboard} target="_blank" rel="noopener" title="Abrir en el tablero" aria-label="Abrir en el tablero">
            ↗
          </a>
        )}
        <button
          type="button"
          className="ib"
          title="Pasar al otro lado"
          aria-label="Pasar al otro lado"
          onClick={() => setLayout((l) => ({ ...l, left: !l.left }))}
        >
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M9 4v16" />
          </svg>
        </button>
        <button type="button" className="ib" title="Minimizar" aria-label="Minimizar" onClick={() => setLayout((l) => ({ ...l, open: false }))}>
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 12h14" />
          </svg>
        </button>
      </div>
      <LiveThread view={view} lost={lost} onChanged={() => void read()} />
      <LiveBox
        view={view}
        page={page}
        picked={picked}
        picking={picking}
        onPick={togglePick}
        onUnpick={() => setPicked(null)}
        onRepick={setPicked}
        onChanged={() => void read()}
      />
    </div>
  );
}

// Minimized: only ronin's seal, with a spinner on it while ronin answers, and how many changes aren't sent.
function Pill({ view, onOpen }: { view: LiveChatView | null; onOpen: () => void }) {
  const working = view?.session.working !== null && view?.session.working !== undefined;
  const unsent = view?.live.unsent.count ?? 0;
  const say = working ? 'ronin está respondiendo' : unsent ? `${unsent} sin enviar` : 'Chat con ronin';

  return (
    <button type="button" className="pill" title={`${say} · Alt+Shift+R lo oculta`} aria-label={say} onClick={onOpen}>
      <span className="seal">浪人</span>
      {working ? <span className="dot live" /> : unsent > 0 && <span className="bd">{unsent}</span>}
    </button>
  );
}

// What the page around says (public/loader.js), and the keys the chat hears itself.
function useFrame(p: {
  writes: boolean;
  picking: boolean;
  togglePick: () => void;
  setPage: (page: string) => void;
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
      else if (data.type === 'page' && data.page) now.setPage(data.page);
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

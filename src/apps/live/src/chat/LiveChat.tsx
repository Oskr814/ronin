import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { keptLayout, showLayout, toParent, type Layout, type Pick } from '../frame.js';
import { readChat, type LiveChatView } from './api.js';
import { LiveBox } from './LiveBox.js';
import { LiveThread } from './LiveThread.js';
import { Panel, Pill, useFrame } from './Panel.js';

// The chat of a live preview (#752, #1084), in an iframe over the preview:
// the conversation of its issue and PR, the same one the dashboard's column
// shows, with the issue's spec in its place, drawn with the conversation's
// components (ui/components/conversation). It reads it every 2 s; ronin's
// answer shows its steps while it works, and its text as far as the answer
// kept it (every 2 s, #1121).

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
  const open = () => setLayout((l) => ({ ...l, open: true }));
  useFrame({ writes, picking, togglePick, setPage, setPicking, setPicked, open });

  if (!layout.open || !view) {
    const working = (view?.session.working ?? null) !== null;
    const unsent = view?.live.unsent.count ?? 0;
    const say = working ? 'ronin está respondiendo' : unsent ? `${unsent} sin enviar` : 'Chat con ronin';

    return <Pill say={say} working={working} count={unsent} onOpen={open} />;
  }

  const { live } = view;
  const sub = [`#${live.item.split('#').at(-1)}`, view.branch, !view.canWrite && 'solo lectura'].filter(Boolean).join(' · ');

  return (
    <Panel
      title={view.title ?? 'Chat con ronin'}
      sub={sub}
      onLayout={setLayout}
      link={
        live.dashboard && (
          <a className="ib" href={live.dashboard} target="_blank" rel="noopener" title="Abrir en el tablero" aria-label="Abrir en el tablero">
            ↗
          </a>
        )
      }
    >
      <LiveThread
        talk={view}
        blocked={view.blocked}
        me={live.me}
        cards={live.cards}
        dashboard={live.dashboard}
        lost={lost}
        onChanged={() => void read()}
        hello={
          live.edits
            ? 'Pide un cambio y lo ves aquí en unos segundos. La conversación es la del tablero: lo que se escribe en uno se ve en el otro.'
            : 'Todavía nadie escribió en esta conversación.'
        }
        writes={view.canWrite}
      />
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
    </Panel>
  );
}

import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { ChatOpen } from '@apps/dashboard/src/shell/context/ChatOpen.js';
import { S } from '@apps/dashboard/src/shell/state/store.js';
import { chatClass, chatOverlays, chatShown, focusText, hideChat, showChat, uncoverPage } from '@apps/dashboard/src/shell/state/chat.js';
import { useMe, useRequest, useRequests } from './api.js';
import { MINE } from './model.js';
import { usePlace } from './path.js';
import { useTalk } from './talk.js';
import { useKeys } from './useKeys.js';
import { useSent } from './useSent.js';
import { Chat } from './components/Chat.js';
import { Decide, type Deciding } from './components/Decide.js';
import { List } from './components/List.js';
import { ListChat } from './components/ListChat.js';
import { Request } from './components/Request.js';
import { Side } from './components/Side.js';
import { Updates } from './components/Updates.js';

const TITLE = { list: 'Mis pedidos', updates: 'Novedades' };

// The dashboard of whoever has the role Pedidos (#1467), experimental: the
// same shell, with only their requests and Novedades, and the conversation
// in the right column. It asks nothing of the team's: its API doesn't exist
// for them (apps/api/asker.ts).
export function MyRequests() {
  const [place, navigate] = usePlace();
  // On a phone, the menu or the page.
  const [m, setM] = useState<'list' | 'detail'>('detail');
  const [deciding, setDeciding] = useState<Deciding | null>(null);
  const me = useMe();
  const list = useRequests();
  const n = place.page === 'request' ? place.n : null;
  const { data: d, error } = useRequest(n);
  const sent = useSent();
  useKeys(place.page !== 'updates', sent);
  const go = useCallback(
    (path: string) => {
      setM('detail');
      setDeciding(null);
      // What was picked is seen: over the page, the chat goes.
      if (S.chat.view === 'full') uncoverPage();
      else if (chatOverlays(false)) hideChat(false);
      navigate(path);
    },
    [navigate],
  );
  const open = useCallback((to: number) => go(`/pedidos/${to}`), [go]);
  // What was asked in the chat goes on in it, as wide as it was.
  const follow = useCallback((to: number) => (S.chat.view === 'full' ? navigate(`/pedidos/${to}`) : open(to)), [navigate, open]);

  const chat = useTalk(me?.email ?? '');
  // From the chat's menu, which stays as it is over the page.
  const pick = (path: string) => {
    setM('detail');
    setDeciding(null);
    navigate(path);
  };
  const start = () => {
    chat.clear();
    pick('/pedidos');
    focusText();
  };

  // Where the chat covers the page, a request that waits for an answer opens on it.
  const answering = d && !d.asker && !d.talk && d.status !== 'proposed' && MINE.includes(d.status) ? d.number : null;
  useEffect(() => {
    if (answering !== null && chatOverlays(false)) showChat(false);
  }, [answering]);

  // What's only a conversation has no page: it goes on beside the list.
  const { setTalk } = chat;
  const talking = d?.talk ? d.number : null;
  useEffect(() => {
    if (talking === null) return;

    setTalk(talking);
    navigate('/pedidos');
    if (chatOverlays(false)) showChat(false);
  }, [talking, setTalk, navigate]);

  if (!me) return null;

  const rows = list.data ?? [];
  const asked = rows.filter((r) => !r.talk);
  const talks = place.page !== 'updates';
  const shown = talks && chatShown(false);
  const others = {
    rows,
    start,
    pick: (to: number) => {
      const talk = rows.some((r) => r.number === to && r.talk);
      if (talk) {
        chat.clear();
        chat.setTalk(to);
      }
      pick(talk ? '/pedidos' : `/pedidos/${to}`);
    },
    open,
  };

  return (
    <>
      <div
        className={`shell mr${talks ? chatClass(false) : ' chat-hidden'}`}
        id="shell"
        style={{ '--chat-w': `${S.chat.width}px` } as CSSProperties}
        data-m={m}
      >
        <Side me={me} rows={asked} place={place} go={go} />
        <main className="center">
          <button className="back" onClick={() => (n === null ? setM('list') : go('/pedidos'))}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d={n === null ? 'M4 6h16M4 12h16M4 18h16' : 'm15 18-6-6 6-6'} />
            </svg>
            <span>{place.page === 'request' ? `P-${place.n}` : TITLE[place.page]}</span>
          </button>
          {place.page === 'updates' ? (
            <Updates />
          ) : place.page === 'list' ? (
            <List rows={asked} open={open} />
          ) : d && !d.talk ? (
            <Request d={d} mails={me.mails} chatShown={shown} onDecide={setDeciding} toList={() => go('/pedidos')} />
          ) : (
            <div className="today pd">{error ? <p className="bad">{error.message}</p> : <div className="empty">Cargando…</div>}</div>
          )}
        </main>
        {place.page === 'list' && <ListChat me={me} sent={sent} chat={chat} others={others} open={follow} />}
        {d && !d.talk && place.page === 'request' && <Chat key={d.number} d={d} me={me} sent={sent} others={others} onDecide={setDeciding} />}
        {place.page === 'list' && !shown && (
          <button type="button" className="mr-ask" onClick={() => showChat(false)}>
            Cuenta qué necesitas
          </button>
        )}
        {talks && !shown && <ChatOpen unread={false} where={location.pathname} onOpen={() => showChat(false)} />}
      </div>
      {deciding && d && <Decide how={deciding} d={d} me={me} close={() => setDeciding(null)} />}
    </>
  );
}

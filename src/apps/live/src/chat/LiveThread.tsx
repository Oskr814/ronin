import { useEffect, useLayoutEffect, useRef } from 'react';
import { linkCommit } from '@ui/components/conversation/commit-link.js';
import { asMessage, interleave, waitNote } from '@ui/components/conversation/entries.js';
import { refLabel, refTitle, type RefShown } from '@ui/components/conversation/ref-label.js';
import { MessageView, Thread, type ThreadParts } from '@ui/components/conversation/Thread.js';
import type { Message } from '@ui/components/conversation/types.js';
import { Working } from '@ui/components/conversation/Working.js';
import type { ChatMessageView, LiveChatView } from './api.js';
import { LiveCard } from './LiveCard.js';
import { Text } from './Text.js';

// The conversation's messages over a preview (#1084) or a prototype (#931),
// as the dashboard's column draws them (shell/context/ChatThread.tsx): a person's in a bubble
// with what it points at above it, ronin's as text with its steps folded,
// its cards among them, and the block of its work where it blocked.

const time = (at: string) => new Date(at).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });

export interface LiveThreadProps {
  talk: Pick<LiveChatView, 'messages' | 'actions' | 'more'>;
  // Its work waits on a person (#1085).
  blocked?: LiveChatView['blocked'];
  me: string;
  // The cards confirmed here, by their action; the rest, in the dashboard, at `dashboard`.
  cards?: string[];
  dashboard?: string | null;
  // With nothing said yet.
  hello: string;
  writes: boolean;
  lost: boolean;
  onChanged: () => void;
}

export function LiveThread({ talk, blocked = null, me, cards = [], dashboard = null, hello, writes, lost, onChanged }: LiveThreadProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const last = talk.messages.at(-1);
  // At the end, it stays at the end as messages come; read higher up, it stays there.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [last?.id, last?.status, last?.steps?.length, last?.text.length, talk.actions.length]);
  // The box grows (an element pointed at, a longer text) and the messages' room shrinks: the end stays in sight.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const keep = new ResizeObserver(() => {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
    });
    keep.observe(el);

    return () => keep.disconnect();
  }, []);

  const refs = new Map(talk.messages.map((m) => [m.id, (m.refs ?? []) as RefShown[]]));
  const parts: ThreadParts = {
    when: time,
    note: waitNote,
    // A change's commit opens in the dashboard, in Archivos.
    text: (m) => (m.text ? <Text text={dashboard ? linkCommit(m.text, (sha) => `${dashboard}?tab=files&commit=${sha}`) : m.text} /> : null),
    // Its text so far (#1121), as the answer keeps it every so often, and what it's doing under it.
    working: (m) => (
      <>
        {m.text && <Text text={m.text} />}
        <Working steps={m.steps ?? []} since={m.at} />
      </>
    ),
    above: (m) => <Refs refs={refs.get(m.id) ?? []} />,
  };

  return (
    <div
      className="lc-body"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {talk.messages.length === 0 && (
        <div className="hello">
          <p>{hello}</p>
          {writes && (
            <p className="m">
              Para señalar algo de la página, usa el puntero o <kbd>E</kbd>. Para ocultar el chat, o volver a mostrarlo, <kbd>Alt</kbd> <kbd>Shift</kbd>{' '}
              <kbd>R</kbd>.
            </p>
          )}
        </div>
      )}
      <Thread label="Mensajes con ronin">
        {talk.more && <div className="chat-mark">Los mensajes anteriores están en el tablero</div>}
        {interleave(talk.messages, talk.actions, blocked).map((entry) =>
          entry.kind === 'message' ? (
            <MessageView key={entry.m.id} m={shown(entry.m, me)} parts={parts} />
          ) : entry.kind === 'card' ? (
            <LiveCard key={`card-${entry.card.id}`} card={entry.card} here={cards.includes(entry.card.action)} dashboard={dashboard} onAnswered={onChanged} />
          ) : (
            <div key="blocked" className="chat-mark note">
              {entry.block.reason ?? 'ronin espera a una persona para seguir.'}
            </div>
          ),
        )}
      </Thread>
      {lost && <div className="lc-note crit">Se perdió la conexión con el chat. Reintentando…</div>}
    </div>
  );
}

// The files attached open in the dashboard, not here: their names, without a link.
function shown(m: ChatMessageView, me: string): Message {
  return { ...asMessage(m, me), files: (m.files ?? []).map(({ name, size }) => ({ name, ...(size !== undefined ? { size } : {}) })) };
}

// What a person's message points at: the element of the page, the comments, the lines.
function Refs({ refs }: { refs: RefShown[] }) {
  if (!refs.length) return null;

  return (
    <div className="refs">
      {refs.map((r, i) => (
        <span key={i} className={`ref ${r.kind}`} title={refTitle(r)}>
          <span>{refLabel(r)}</span>
        </span>
      ))}
    </div>
  );
}

import { useEffect, useLayoutEffect, useRef } from 'react';
import { asMessage, interleave, waitNote } from '@ui/components/conversation/entries.js';
import { refLabel, refTitle, type RefShown } from '@ui/components/conversation/ref-label.js';
import { MessageView, Thread, type ThreadParts } from '@ui/components/conversation/Thread.js';
import type { Message } from '@ui/components/conversation/types.js';
import { Working } from '@ui/components/conversation/Working.js';
import type { ChatMessageView, LiveChatView } from './api.js';
import { LiveCard } from './LiveCard.js';
import { Text } from './Text.js';

// The conversation's messages in the preview (#1084), as the dashboard's
// column draws them (shell/context/ChatThread.tsx): a person's in a bubble
// with what it points at above it, ronin's as text with its steps folded,
// its cards among them, and the block of its work where it blocked.

const time = (at: string) => new Date(at).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' });

export function LiveThread({ view, lost, onChanged }: { view: LiveChatView; lost: boolean; onChanged: () => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const last = view.messages.at(-1);
  // At the end, it stays at the end as messages come; read higher up, it stays there.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [last?.id, last?.status, last?.steps?.length, last?.text.length, view.actions.length]);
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

  const live = view.live;
  const refs = new Map(view.messages.map((m) => [m.id, (m.refs ?? []) as RefShown[]]));
  const parts: ThreadParts = {
    when: time,
    note: waitNote,
    text: (m) => (m.text ? <Text text={m.text} /> : null),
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
      {view.messages.length === 0 && (
        <div className="hello">
          <p>
            {live.edits
              ? 'Pide un cambio y lo ves aquí en unos segundos. La conversación es la del tablero: lo que se escribe en uno se ve en el otro.'
              : 'Todavía nadie escribió en esta conversación.'}
          </p>
          {view.canWrite && (
            <p className="m">
              Para señalar algo de la página, usa el puntero o <kbd>E</kbd>. Para ocultar el chat, o volver a mostrarlo, <kbd>Alt</kbd> <kbd>Shift</kbd>{' '}
              <kbd>R</kbd>.
            </p>
          )}
        </div>
      )}
      <Thread label="Mensajes con ronin">
        {view.more && <div className="chat-mark">Los mensajes anteriores están en el tablero</div>}
        {interleave(view.messages, view.actions, view.blocked).map((entry) =>
          entry.kind === 'message' ? (
            <MessageView key={entry.m.id} m={shown(entry.m, live.me)} parts={parts} />
          ) : entry.kind === 'card' ? (
            <LiveCard
              key={`card-${entry.card.id}`}
              card={entry.card}
              here={live.cards.includes(entry.card.action)}
              dashboard={live.dashboard}
              onAnswered={onChanged}
            />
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

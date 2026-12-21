import { useRef } from 'react';
import { chatKey, useChat } from '@apps/dashboard/src/lib/chat/api.js';
import { useSpec } from '@apps/dashboard/src/lib/spec.js';
import type { SpecShown } from '@apps/dashboard/src/pages/item/SpecThread.js';
import { itemById, queryClient, S } from '../state.js';
import { chatShown, hideChat, newChat, showChat, toggleChatFull } from '../state/chat.js';
import { ChatThread } from './ChatThread.js';
import { SpecPins } from '@apps/dashboard/src/pages/item/components/SpecThread/Pins.js';
import { ChatTitle } from './ChatTitle.js';
import { Grip } from './Grip.js';
import { History } from './History.js';

// The right column: the chat with ronin (#1078). The open item's
// conversation, or the workspace's when none is open. Its buttons go in a
// row of their own on the right, above what scrolls, with the column's
// background: without an item, the person's conversations in the workspace
// and a new one. Hidden, a button on the right edge shows it again, with a
// dot when there's something to read.
// What it had before is where it belongs: an item's links, checks, runs,
// slices and notices on its page (pages/item), a project's issues on
// theirs, the runner and the previews in the status bar, and the person's
// access in Ajustes.
export function Context({ wide }: { wide: boolean }) {
  const item = itemById(S.sel)?.id ?? null;
  const { data, error } = useChat(item);
  // An issue's spec is part of its conversation (#1086).
  const spec = useSpec(item ?? '', item !== null).data;
  const scroller = useRef<HTMLDivElement>(null);
  const shown = chatShown(wide);
  const full = S.chat.view === 'full';

  return (
    <>
      <aside className="ctx" id="ctx" aria-label="Chat con ronin">
        {!full && <Grip />}
        <div className="ctx-tools">
          {/* A spec's chat is one (#1209), whichever of its pages is open. */}
          {data?.thread && <ChatTitle thread={data.thread} repo={data.repo} />}
          {!item && <History />}
          {!item && Boolean(data?.messages.length) && (
            <button
              type="button"
              title="Conversación nueva"
              aria-label="Conversación nueva"
              onClick={() => {
                newChat();
                void queryClient.resetQueries({ queryKey: chatKey(null) });
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" />
                <path d="M17.5 2.5a2.1 2.1 0 0 1 3 3L12 14l-4 1 1-4z" />
              </svg>
            </button>
          )}
          <button
            type="button"
            title={full ? 'Volver al costado' : 'Pantalla completa'}
            aria-label={full ? 'Volver al costado' : 'Pantalla completa'}
            onClick={toggleChatFull}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={full ? 'M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7' : 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7'} />
            </svg>
          </button>
          <button type="button" title="Ocultar el chat (.)" aria-label="Ocultar el chat" onClick={() => hideChat(wide)}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M15 4v16M8 10l2 2-2 2" />
            </svg>
          </button>
        </div>
        {item && <SpecPins spec={spec} />}
        <div className="ctx-scroll" ref={scroller}>
          {error ? (
            <p className="ctx-err" role="alert">
              {error.message}
            </p>
          ) : (
            data && <ChatThread item={item} view={data} shown={shown} scroller={scroller} spec={item && spec?.session ? (spec as SpecShown) : null} />
          )}
        </div>
      </aside>
      {!shown && (
        <button type="button" className="chat-open" title="Mostrar el chat (.)" aria-label="Mostrar el chat" onClick={() => showChat(wide)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 5h16v11H9l-5 4z" />
          </svg>
          {data?.unread && <i className="unr" title="Hay mensajes sin leer" />}
        </button>
      )}
    </>
  );
}

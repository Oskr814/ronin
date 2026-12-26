import { Suspense, useRef } from 'react';
import { chatKey, useChat } from '@apps/dashboard/src/lib/chat/api.js';
import { useSpec } from '@apps/dashboard/src/lib/spec.js';
import type { SpecShown } from '@apps/dashboard/src/pages/item/SpecThread.js';
import { itemById, queryClient, S } from '../state.js';
import { chatShown, hideChat, newChat, showChat, toggleChatFull } from '../state/chat.js';
import { ChatOpen } from './ChatOpen.js';
import { ChatThread } from './ChatThread.js';
import { SpecPins } from '@apps/dashboard/src/pages/item/components/SpecThread/Pins.js';
import { ChatTitle } from './ChatTitle.js';
import { Grip } from './Grip.js';
import { closeReport, openReport } from '../report/flow.js';
import { lazyNamed } from '../lazy.js';
import { History } from './History.js';

const ReportChat = lazyNamed(() => import('../report/ReportChat.js'), 'ReportChat');

// The right column: the chat with ronin (#1078). The open item's
// conversation, or the workspace's when none is open. Its buttons go in a
// row of their own on the right, above what scrolls, with the column's
// background: without an item, the person's conversations in the workspace
// and a new one. Hidden, a button on the right edge shows it again, with a
// dot when there's something to read, out of the way of the page (ChatOpen).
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
  const report = S.report;

  return (
    <>
      <aside className="ctx" id="ctx" aria-label="Chat">
        {!full && <Grip />}
        <div className="ctx-tools">
          {/* A spec's chat is one (#1209), whichever of its pages is open. */}
          {report && <div className="ctx-title">Reportar un error</div>}
          {!report && data?.thread && <ChatTitle thread={data.thread} repo={data.repo} />}
          {!report && !item && <History />}
          {!report && !item && Boolean(data?.messages.length) && (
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
          {report ? (
            <button type="button" title="Volver al chat" aria-label="Volver al chat" onClick={closeReport}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />
              </svg>
            </button>
          ) : (
            <button type="button" title="Reportar un error del tablero" aria-label="Reportar un error del tablero" onClick={openReport}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 9a4 4 0 0 1 8 0M7 9h10v5a5 5 0 0 1-10 0zM12 11v8M3 13h4M17 13h4M4.5 7 7 9.5M19.5 7 17 9.5M4.5 20l3-3M19.5 20l-3-3M9.5 5.5 8 3.5M14.5 5.5 16 3.5" />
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
        {!report && item && <SpecPins spec={spec} />}
        <div className="ctx-scroll" ref={scroller}>
          {report ? (
            <Suspense fallback={null}>
              <ReportChat r={report} scroller={scroller} />
            </Suspense>
          ) : error ? (
            <p className="ctx-err" role="alert">
              {error.message}
            </p>
          ) : (
            data && <ChatThread item={item} view={data} shown={shown} scroller={scroller} spec={item && spec?.session ? (spec as SpecShown) : null} />
          )}
        </div>
      </aside>
      {!shown && <ChatOpen unread={Boolean(data?.unread)} where={`${S.page ?? ''}|${item ?? ''}`} onOpen={() => showChat(wide)} />}
    </>
  );
}

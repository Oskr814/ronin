import type { ReactNode, Ref } from 'react';
import { Grip } from '@apps/dashboard/src/shell/context/Grip.js';
import { FullButton } from '@apps/dashboard/src/shell/context/FullButton.js';
import { S } from '@apps/dashboard/src/shell/state/store.js';
import { hideChat } from '@apps/dashboard/src/shell/state/chat.js';

// The right column of the role Pedidos (#1467): the same as the
// dashboard's (shell/context/Context.tsx), with its title and the buttons
// that open it over the page and hide it.
export function Column({
  title,
  sub,
  tools,
  scroller,
  children,
}: {
  title: string;
  sub?: string;
  tools?: ReactNode;
  scroller?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  return (
    <aside className="ctx" id="ctx" aria-label="Chat">
      {S.chat.view !== 'full' && <Grip />}
      <div className="ctx-tools">
        <div className="ctx-title">
          {title} {sub && <span>{sub}</span>}
        </div>
        {tools}
        <FullButton />
        <button type="button" title="Ocultar el chat (.)" aria-label="Ocultar el chat" onClick={() => hideChat(false)}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <path d="M15 4v16M8 10l2 2-2 2" />
          </svg>
        </button>
      </div>
      <div className="ctx-scroll" ref={scroller}>
        {children}
      </div>
    </aside>
  );
}

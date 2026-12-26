import { useEffect } from 'react';
import { S } from '@apps/dashboard/src/shell/state/store.js';
import { hideChat, toggleChat } from '@apps/dashboard/src/shell/state/chat.js';
import type { Sent } from './useSent.js';

// The keys of the role Pedidos (#1467), the team's for its chat
// (shell/Shell.tsx): . shows or hides it; Esc takes back the message just
// sent, or closes the chat where it covers the page.
export function useKeys(chat: boolean, sent: Sent) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!chat || event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      const typing = event.metaKey || event.ctrlKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as Element | null)?.tagName ?? '');
      if (event.key === '.' && !typing) {
        event.preventDefault();
        toggleChat(false);
      }
      if (event.key !== 'Escape') return;
      if (sent.held && !typing) void sent.edit();
      else if (S.chat.over && S.chat.view !== 'full') hideChat(false);
    };
    document.addEventListener('keydown', onKey);

    return () => document.removeEventListener('keydown', onKey);
  });
}

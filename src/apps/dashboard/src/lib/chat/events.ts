import { queryClient } from '@apps/dashboard/src/shell/state.js';
import { requestOf } from '@apps/dashboard/src/shell/state/chat-item.js';
import { liveTextArrived } from '@apps/dashboard/src/lib/spec-live.js';
import type { ChatPartRead } from '@apps/api/dashboard/chat/types.js';
import type { ChatView } from './api.js';

// What the bus says of the chat (#1079): a conversation changed, and the
// text of an answer as it's written. The live text goes where the spec's
// goes (spec-live.ts), under the conversation's own key.

export const chatLiveKey = (conversation: string) => `chat:${conversation}`;

// The conversation that changed reads itself again, if it's open: by its id, or by one of its items.
export function chatChanged(e: { conversation?: string; items?: string[] }): void {
  // A request decided in its chat (#1467): its page says it.
  for (const item of e.items ?? []) {
    const n = requestOf(item);
    if (n !== null) void queryClient.invalidateQueries({ queryKey: ['request', n] });
  }
  void queryClient.invalidateQueries({
    predicate: (q) => {
      // A part of a spec's that's unfolded (#1209): its summary may have come.
      if (q.queryKey[0] === 'chat-part') return (q.state.data as ChatPartRead | undefined)?.messages.some((m) => m.conversation === e.conversation) ?? false;
      if (q.queryKey[0] !== 'chat') return false;

      const view = q.state.data as ChatView | undefined;
      const { thread } = view ?? {};
      const items = new Set(thread?.parts.flatMap((p) => p.items));
      if ((e.conversation !== undefined && thread?.conversations.includes(e.conversation)) || (e.items ?? []).some((i) => items.has(i))) return true;

      return (e.conversation !== undefined && view?.id === e.conversation) || (e.items ?? []).includes(String(q.queryKey[1]));
    },
  });
}

export function chatTextArrived(e: { conversation: string; n: number; from: number; add: string }): void {
  liveTextArrived({ session: chatLiveKey(e.conversation), n: e.n, from: e.from, add: e.add });
}

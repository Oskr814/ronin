import { useQuery } from '@tanstack/react-query';
import type { ItemOrigin } from '@apps/dashboard/src/api.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { originKey, queryClient } from '@apps/dashboard/src/shell/state.js';

// Where an issue created from the chat comes from (#1146): a line of the
// conversation's own at the start of the issue's, as a part's mark, to the
// person's conversation of the workspace it came from. Only its title: what
// was said there stays there. Read with the item's runs; to anyone else, nothing.
export function useChatOrigin(item: string | null): ItemOrigin | null {
  const key = originKey(item ?? '');
  const { data } = useQuery({ queryKey: key, queryFn: async () => queryClient.getQueryData<ItemOrigin | null>(key) ?? null, enabled: false });

  return item ? (data ?? null) : null;
}

export function ChatOrigin({ origin }: { origin: ItemOrigin }) {
  const shell = useShell();

  return (
    <button type="button" className="chat-mark chat-origin" onClick={() => shell.openConversation(origin.conversation)}>
      <span>
        Salió de tu conversación <b>{origin.title ? `«${origin.title}»` : 'sin título'}</b>
      </span>
    </button>
  );
}

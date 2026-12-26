import { useEffect, useState } from 'react';
import { usePopup } from '@apps/dashboard/src/lib/popup.js';
import { chatHistory, chatKey, type ChatHistory } from '@apps/dashboard/src/lib/chat/api.js';
import { ago } from '@ui/time.js';
import { queryClient, S } from '../state.js';
import { focusText, newChat, openChat } from '../state/chat.js';
import { HistoryMenu } from './HistoryMenu.js';

// Conversaciones (#1078): the person's own in the workspace, the last used
// first, each with its title, how long ago it was used and a dot when it
// has something unread, or that it's still being answered. Read each time it
// opens; chosen, the chat shows it.
export function History({ started }: { started: boolean }) {
  const pop = usePopup<HTMLDivElement>();
  const [list, setList] = useState<ChatHistory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = async (before?: string) => {
    setLoading(true);
    setError(null);
    try {
      const page = await chatHistory(before);
      setList((had) => (before && had ? { conversations: [...had.conversations, ...page.conversations], more: page.more } : page));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (pop.open) void load();
  }, [pop.open]);
  const pick = (id: string) => {
    pop.toggle();
    if (id === S.chat.conversation) return;

    openChat(id);
    void queryClient.resetQueries({ queryKey: chatKey(null) });
  };
  const start = () => {
    newChat();
    void queryClient.resetQueries({ queryKey: chatKey(null) });
    focusText();
  };
  const shown = list?.conversations ?? [];

  return (
    <HistoryMenu pop={pop} title="Conversaciones" add="Nueva conversación" started={started} onAdd={start}>
      {error && <p className="d">{error}</p>}
      {list && !shown.length && <p className="d">Todavía no hay conversaciones en este workspace.</p>}
      {shown.map((c) => (
        <button key={c.id} type="button" role="menuitemradio" aria-checked={c.id === S.chat.conversation} onClick={() => pick(c.id)}>
          <b>{c.title ?? 'Sin título'}</b>
          <span className="d">{c.busy ? 'Respondiendo' : ago(c.activeAt)}</span>
          {c.unread && <i className="unr" title="Hay mensajes sin leer" />}
        </button>
      ))}
      {list?.more && (
        <button type="button" className="more" disabled={loading} onClick={() => void load(shown.at(-1)?.id)}>
          {loading ? 'Cargando…' : 'Ver más'}
        </button>
      )}
      {!list && loading && <p className="d">Cargando…</p>}
    </HistoryMenu>
  );
}

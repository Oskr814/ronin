import { ApiError } from '@apps/dashboard/src/api.js';
import { queryClient, S } from '@apps/dashboard/src/shell/state.js';
import { reread } from '@apps/dashboard/src/shell/state/reading.js';
import type { ChatActionView, ChatView } from '@apps/api/dashboard/chat/types.js';
import { chatKey } from './api.js';

// ronin's cards in the chat (#1081): what it asked for from the page, which
// only who asked confirms. Each answer is the card as it is now, a 409 too:
// the conversation draws it at once, before the bus says so.

export type { ChatActionView };

export type CardAnswer = 'confirm' | 'cancel' | 'retry' | 'other';

// The card as the API left it: in its place, or after the one it was asked again from.
function keep(item: string | null, card: ChatActionView): void {
  queryClient.setQueryData<ChatView>(chatKey(item), (c) => {
    if (!c) return c;
    const had = c.actions ?? [];

    return { ...c, actions: had.some((a) => a.id === card.id) ? had.map((a) => (a.id === card.id ? { ...a, ...card } : a)) : [...had, card] };
  });
}

const isCard = (out: unknown): out is ChatActionView =>
  typeof (out as { id?: unknown } | null)?.id === 'string' && typeof (out as { status?: unknown }).status === 'string';

// Why nothing was done, when it wasn't: the API's words.
export async function answerCard(item: string | null, id: string, answer: CardAnswer): Promise<string | null> {
  const response = await fetch(`/api/chat/actions/${encodeURIComponent(id)}/${answer === 'other' ? 'confirm' : answer}`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    // Its second button confirms it too, the other way (#1467).
    body: JSON.stringify(answer === 'other' ? { other: true } : {}),
  });
  const out = (await response.json().catch(() => null)) as (ChatActionView & { error?: string }) | null;
  if (isCard(out)) keep(item, out);
  // Done: the item open and the list, with its parts, are read again before the bus says so.
  if (isCard(out) && out.status === 'done' && S.sel) void reread(S.sel);
  if (response.ok) return null;
  if (response.status === 409 && out?.error) return out.error;

  throw new ApiError(out?.error ?? 'No se pudo. Vuelve a intentarlo.', response.status, out as Record<string, unknown> | null);
}

// The messages, the cards and the block in one list, as the preview's chat
// draws them too (#1084).
export { interleave } from '@ui/components/conversation/entries.js';

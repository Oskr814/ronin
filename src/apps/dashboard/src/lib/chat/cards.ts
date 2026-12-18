import { ApiError } from '@apps/dashboard/src/api.js';
import { queryClient, S } from '@apps/dashboard/src/shell/state.js';
import { loadDetail } from '@apps/dashboard/src/shell/state/reading.js';
import type { ChatActionView, ChatMessageView, ChatView } from '@apps/api/dashboard/chat/types.js';
import { chatKey } from './api.js';

// ronin's cards in the chat (#1081): what it asked for from the page, which
// only who asked confirms. Each answer is the card as it is now, a 409 too:
// the conversation draws it at once, before the bus says so.

export type { ChatActionView };

export type CardAnswer = 'confirm' | 'cancel' | 'retry';

// The card as the API left it: in its place, or after the one it was asked again from.
function keep(item: string | null, card: ChatActionView): void {
  queryClient.setQueryData<ChatView>(chatKey(item), (c) => {
    if (!c) return c;
    const had = c.actions ?? [];

    return { ...c, actions: had.some((a) => a.id === card.id) ? had.map((a) => (a.id === card.id ? card : a)) : [...had, card] };
  });
}

const isCard = (out: unknown): out is ChatActionView =>
  typeof (out as { id?: unknown } | null)?.id === 'string' && typeof (out as { status?: unknown }).status === 'string';

// Why nothing was done, when it wasn't: the API's words.
export async function answerCard(item: string | null, id: string, answer: CardAnswer): Promise<string | null> {
  const response = await fetch(`/api/chat/actions/${encodeURIComponent(id)}/${answer}`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: '{}',
  });
  const out = (await response.json().catch(() => null)) as (ChatActionView & { error?: string }) | null;
  if (isCard(out)) keep(item, out);
  // Done: the item open reads its head again, before the bus says so.
  if (isCard(out) && out.status === 'done' && S.sel) void loadDetail(S.sel);
  if (response.ok) return null;
  if (response.status === 409 && out?.error) return out.error;

  throw new ApiError(out?.error ?? 'No se pudo. Vuelve a intentarlo.', response.status, out as Record<string, unknown> | null);
}

// The messages and the cards in one list: each card after the answer to the
// message that asked for it (or that message, while there's none), and by
// when, the one whose message isn't shown.
export type ThreadEntry = { kind: 'message'; m: ChatMessageView } | { kind: 'card'; card: ChatActionView };

export function interleave(messages: ChatMessageView[], cards: ChatActionView[] = []): ThreadEntry[] {
  const after = new Map<number, ChatActionView[]>();
  const loose: ChatActionView[] = [];
  for (const card of [...cards].sort((a, b) => a.at.localeCompare(b.at))) {
    const anchor = card.after === null ? undefined : messages.findLast((m) => m.n === card.after || m.replyTo === card.after);
    if (anchor) after.set(anchor.n, [...(after.get(anchor.n) ?? []), card]);
    else loose.push(card);
  }

  const entries: ThreadEntry[] = [];
  for (const m of messages) {
    while (loose.length && loose[0]!.at < m.at) entries.push({ kind: 'card', card: loose.shift()! });
    entries.push({ kind: 'message', m });
    for (const card of after.get(m.n) ?? []) entries.push({ kind: 'card', card });
  }

  return [...entries, ...loose.map((card) => ({ kind: 'card' as const, card }))];
}

import { ApiError } from '@apps/dashboard/src/api.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';
import type { ChatPreviewFailure, ChatView } from '@apps/api/dashboard/chat/types.js';
import { chatKey } from './api.js';

// A preview that didn't come up, in the chat (#1082): Volver a intentar asks
// for it again as the page does, once. On a 409 someone already did: the
// message says who, as the API answers.

export type { ChatPreviewFailure };

function keep(item: string | null, conversation: string, n: number, preview: ChatPreviewFailure): void {
  queryClient.setQueryData<ChatView>(chatKey(item), (c) =>
    c ? { ...c, messages: c.messages.map((m) => (m.n === n && (m.conversation ?? c.id) === conversation ? { ...m, preview } : m)) } : c,
  );
}

export async function retryPreview(item: string | null, conversation: string, n: number): Promise<void> {
  const response = await fetch(`/api/chat/${encodeURIComponent(conversation)}/messages/${n}/retry`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: '{}',
  });
  const out = (await response.json().catch(() => null)) as { preview?: ChatPreviewFailure; error?: string } | null;
  if (out?.preview) keep(item, conversation, n, out.preview);
  if (response.ok) return;

  throw new ApiError(out?.error ?? 'No se pudo. Vuelve a intentarlo.', response.status, out as Record<string, unknown> | null);
}

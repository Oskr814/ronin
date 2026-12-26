import { chatKey, sayInChat, type ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';
import { revealChat } from '@apps/dashboard/src/shell/state/chat.js';
import { requestItem } from '@apps/dashboard/src/shell/state/chat-item.js';

// Ver el alcance (#1467): the request's chat, asking how big it is when
// nothing was said there yet.

export const SCOPE_QUESTION = '¿Qué tan grande es? ¿Hace falta un spec?';

export async function askScope(n: number, me: string): Promise<void> {
  const item = requestItem(n);
  const view = queryClient.getQueryData<ChatView>(chatKey(item));
  revealChat();
  if (!view?.canWrite || view.messages.length) return;

  await sayInChat(item, me, 'ask', SCOPE_QUESTION);
}

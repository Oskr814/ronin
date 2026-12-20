import { ApiError } from '@apps/dashboard/src/api.js';
import { sendSpecMessage, specKey, type SpecConversation, type SpecMessage, type SpecSession } from '@apps/dashboard/src/lib/spec.js';
import type { SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';

// The person's message at once, as queued, until the conversation is read
// again; if it doesn't go, it leaves and the box gets it back.
export async function send(item: SnapshotItem, session: SpecSession, me: string, text: string, files: File[], toast: (text: string) => void): Promise<boolean> {
  const key = specKey(item.id);
  const n = -Date.now();
  const pending: SpecMessage = {
    n,
    author: me,
    text,
    attachments: files.map((f) => ({ name: f.name, type: f.type, size: f.size })),
    status: 'queued',
    steps: [],
    suggestions: [],
    questions: [],
    later: 0,
    said: '',
    changed: [],
    createdAt: new Date().toISOString(),
    endedAt: null,
  };
  queryClient.setQueryData<SpecConversation>(key, (c) => (c ? { ...c, messages: [...c.messages, pending] } : c));
  try {
    await sendSpecMessage(session.id, text, files);
    void queryClient.invalidateQueries({ queryKey: key });
    return true;
  } catch (e) {
    queryClient.setQueryData<SpecConversation>(key, (c) => (c ? { ...c, messages: c.messages.filter((x) => x.n !== n) } : c));
    toast(`No se pudo mandar el mensaje: ${e instanceof ApiError || e instanceof Error ? e.message : 'vuelve a intentarlo'}`);
    return false;
  }
}

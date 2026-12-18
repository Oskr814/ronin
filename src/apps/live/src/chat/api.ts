import type { LiveChatView } from '@apps/api/dashboard/live-relay.js';
import type { ChatActionView, ChatMessageView } from '@apps/api/dashboard/chat/types.js';
import type { Pick } from '../frame.js';

// The chat of a live preview (#1084): the conversation of its issue and PR,
// the dashboard's own. The preview's process passes what the page asks for
// to the dashboard's API (apps/api/dashboard/live-relay.ts), on behalf of
// who entered it.

export type { ChatActionView, ChatMessageView, LiveChatView };

export const API = '/__ronin/api';

export type Mode = 'ask' | 'change';

// Why it couldn't, in the API's words.
export class Refused extends Error {}

export async function readChat(): Promise<LiveChatView | null> {
  const res = await fetch(`${API}/chat`, { headers: { Accept: 'application/json' } });

  return res.ok ? ((await res.json()) as LiveChatView) : null;
}

export async function post(path: string, body: Record<string, unknown> = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${API}/${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Ronin-Live': '1' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Refused('Se perdió la conexión con el chat. Se puede volver a intentar.');
  }
  const out = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new Refused(out?.error ?? 'No se pudo. Se puede volver a intentar.');

  return out;
}

// A message from the preview: the page open and the element pointed at go with it as a reference.
export function sendMessage(text: string, mode: Mode, page: string, pick: Pick | null): Promise<unknown> {
  const element = pick ? { label: pick.label, selector: pick.selector, component: pick.component, file: pick.file } : undefined;
  const ref = { kind: 'preview', page: (page || '/').slice(0, 500), ...(element ? { element } : {}) };

  return post('chat/messages', { clientId: clientId(), text, mode, refs: JSON.stringify([ref]) });
}

// randomUUID only exists over https; a preview may be served over http.
const clientId = () =>
  typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

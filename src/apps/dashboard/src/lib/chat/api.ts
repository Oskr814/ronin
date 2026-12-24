import { useQuery } from '@tanstack/react-query';
import { ApiError } from '@apps/dashboard/src/api.js';
import { api, queryClient, S } from '@apps/dashboard/src/shell/state.js';
import { chatStarted } from '@apps/dashboard/src/shell/state/chat.js';
import type {
  ChatBlockView,
  ChatHistory,
  ChatMessageView,
  ChatOptions,
  ChatPartRead,
  ChatRef,
  ChatSent,
  ChatSessionChosen,
  ChatView,
} from '@apps/api/dashboard/chat/types.js';

// The chat with ronin in the right column (#1078), as the dashboard reads
// and writes it (#1079): the open item's conversation, or the workspace's
// when none is open; what the person writes to it, with files; stopping the
// answer to them, and how far they read.

export type { ChatBlockView, ChatHistory, ChatMessageView, ChatOptions, ChatView };

export const chatKey = (item: string | null) => ['chat', item ?? 'workspace'];

function chatPath(item: string | null, before?: string): string {
  const query = new URLSearchParams();
  if (item) query.set('item', item);
  else if (S.chat.conversation) query.set('conversation', S.chat.conversation);
  if (before !== undefined) query.set('before', before);
  const q = query.toString();

  return `/api/chat${q ? `?${q}` : ''}`;
}

// Whether the page's part closed (#1209): then what it had is folded, and doesn't stay above.
const closed = ({ thread }: ChatView) => thread?.parts.find((p) => p.key === thread.here)?.closed;

// Read again, its earlier messages the person asked to see stay above the new ones.
async function readChat(item: string | null): Promise<ChatView> {
  const read = await api<ChatView>(chatPath(item));
  if (!Array.isArray(read?.messages)) throw new Error('No se pudo leer la conversación.');

  const had = queryClient.getQueryData<ChatView>(chatKey(item));
  const first = read.messages[0];
  if (!had || had.id !== read.id || first === undefined || closed(had) !== closed(read)) return read;

  // In a spec's (#1209), by their place: each conversation counts its own.
  const at = had.messages.findIndex((m) => m.id === first.id);
  const earlier = read.thread ? had.messages.slice(0, Math.max(at, 0)) : had.messages.filter((m) => m.n > 0 && m.n < first.n);

  // The cards among them come with them.
  const cards = new Set(read.actions?.map((a) => a.id));
  const actions = [...(had.actions ?? []).filter((a) => !cards.has(a.id)), ...(read.actions ?? [])];

  return earlier.length ? { ...read, messages: [...earlier, ...read.messages], actions, more: had.more } : read;
}

// ronin answering, or a person's message it hasn't taken yet.
export const waiting = (view: ChatView | undefined) =>
  view !== undefined && (view.session.working != null || view.messages.some((m) => !m.fromAgent && m.status === 'queued'));

export function useChat(item: string | null, enabled = true) {
  return useQuery({
    queryKey: chatKey(item),
    queryFn: () => readChat(item),
    enabled,
    // The bus says when it changes (shell/state/routes.ts); this, in case a
    // notice was lost while ronin answers or a message waits for it (#1184).
    refetchInterval: (q) => (waiting(q.state.data) ? 15_000 : false),
  });
}

// The messages before the first one shown, above it.
export async function showEarlier(item: string | null): Promise<void> {
  const key = chatKey(item);
  const had = queryClient.getQueryData<ChatView>(key);
  const first = had?.messages.find((m) => m.n > 0);
  if (!had || first === undefined) return;

  const older = await api<ChatView>(chatPath(item, had.thread ? first.id : String(first.n)));
  queryClient.setQueryData<ChatView>(key, (c) => {
    if (!c) return c;
    const shown = new Set(older.messages.map((m) => m.id));
    const cards = new Set(older.actions?.map((a) => a.id));

    return {
      ...c,
      messages: [...older.messages, ...c.messages.filter((m) => !shown.has(m.id))],
      actions: [...(older.actions ?? []), ...(c.actions ?? []).filter((a) => !cards.has(a.id))],
      more: older.more,
    };
  });
}

// A part of a spec's chat that closed, unfolded (#1209).
export const partKey = (spec: string, part: string) => ['chat-part', spec, part];

export const readChatPart = (item: string, part: string) => api<ChatPartRead>(`/api/chat/part?${new URLSearchParams({ item, part })}`);

// The routes that take multipart, by hand, with the API's explanation when it refuses.
async function post<T>(path: string, body: string | FormData): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) };
  const response = await fetch(path, { method: 'POST', headers, body });
  const out = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) throw new ApiError(out?.error ?? 'No se pudo. Vuelve a intentarlo.', response.status, out);

  return out as T;
}

export interface ChatSend {
  // One per message: sent again, the server doesn't take it twice.
  clientId: string;
  text: string;
  files: File[];
  // The item's conversation, the workspace's by its id, or none: a new one of the workspace.
  item: string | null;
  conversation: string | null;
  // The skill it asks for, with «/».
  skill?: string;
  // The session's: in Cambiar, ronin may change the branch.
  mode?: 'ask' | 'change';
  // The comments and lines added from the page (#1080).
  refs?: ChatRef[];
  // Written in the box: ronin waits a moment before reading it (held.ts).
  hold?: boolean;
}

export async function sendChat(m: ChatSend): Promise<ChatSent> {
  const body = new FormData();
  body.append('clientId', m.clientId);
  body.append('text', m.text);
  body.append('mode', m.mode ?? 'ask');
  if (m.skill) body.append('skill', m.skill);
  if (m.hold) body.append('hold', '1');
  body.append('refs', JSON.stringify(m.refs ?? []));
  // Where the person is, never the host.
  body.append('pageUrl', `${location.pathname}${location.search}`);
  if (m.item) body.append('item', m.item);
  else if (m.conversation) body.append('conversation', m.conversation);
  for (const f of m.files) body.append('files', f);

  return post('/api/chat/messages', body);
}

// What the person chooses for their session: the mode, the model or its
// effort. In a workspace's nobody wrote in yet, it starts one; the cache
// takes the session as the API says it is now.
// `agent`: another agent connection (#1302), whose models the chat reads again.
export async function chooseChat(item: string | null, choice: { mode?: 'ask' | 'change'; model?: string; effort?: string; agent?: string }): Promise<void> {
  const where = item ? { item } : S.chat.conversation ? { conversation: S.chat.conversation } : {};
  const done = await api<ChatSessionChosen>('/api/chat/session', { method: 'PATCH', body: JSON.stringify({ ...where, ...choice }) });
  queryClient.setQueryData<ChatView>(chatKey(item), (c) => (c ? { ...c, id: done.conversation, session: done.session } : c));
  if (!item) chatStarted(done.conversation);
  if (choice.agent) await queryClient.invalidateQueries({ queryKey: chatKey(item) });
}

// The person's own conversations in the workspace, the last used first; `before`: the last one shown.
export function chatHistory(before?: string): Promise<ChatHistory> {
  return api<ChatHistory>(`/api/chat/history${before ? `?before=${encodeURIComponent(before)}` : ''}`);
}

// Stops ronin's answer to the person.
export async function stopChat(conversation: string): Promise<void> {
  await post(`/api/chat/${encodeURIComponent(conversation)}/stop`, '{}');
}

// Editar (#1356): the message out of the conversation, if ronin hasn't read it.
export async function withdrawChat(conversation: string, n: number): Promise<void> {
  await post(`/api/chat/${encodeURIComponent(conversation)}/messages/${n}/withdraw`, '{}');
}

// What the person asks of their own session: Compactar, or Limpiar (a new context).
export async function askSession(conversation: string, what: 'compact' | 'fresh'): Promise<void> {
  await post(`/api/chat/${encodeURIComponent(conversation)}/${what}`, '{}');
}

export async function markRead(conversation: string, n: number): Promise<void> {
  await post(`/api/chat/${encodeURIComponent(conversation)}/read`, JSON.stringify({ n }));
}

// Why the files can't go, as the API says it: too many, of a type the chat doesn't take, or too heavy.
export function attachRefusal(files: File[], o: ChatOptions['files']): string | null {
  if (files.length > o.max) return `Se adjuntan hasta ${o.max} archivos por mensaje.`;

  const odd = files.find((f) => !accepts(f, o.types));
  if (odd) return `«${odd.name}» no se puede adjuntar: se aceptan ${o.types.join(', ')}.`;

  const heavy = files.find((f) => f.size > o.maxBytes);
  if (heavy) return `«${heavy.name}» pesa más de ${Math.round(o.maxBytes / 1024 / 1024)} MB.`;

  return null;
}

// A type is an extension (.png), a MIME type (image/png) or a family (image/*).
function accepts(f: File, types: string[]): boolean {
  if (!types.length) return true;

  const name = f.name.toLowerCase();

  return types.some((t) => {
    const type = t.toLowerCase();
    if (type.startsWith('.')) return name.endsWith(type);
    if (type.endsWith('/*')) return f.type.startsWith(type.slice(0, -1));

    return f.type === type;
  });
}

// The person's message at once, until the conversation is read again.
export function pendingMessage(clientId: string, me: string, text: string, files: File[]): ChatMessageView {
  return {
    id: clientId,
    n: -Date.now(),
    author: me,
    login: me,
    fromAgent: false,
    at: new Date().toISOString(),
    text,
    status: 'queued',
    replyTo: null,
    ...(files.length ? { files: files.map((f) => ({ name: f.name, size: f.size })) } : {}),
  };
}

// A message the page writes for the person with one click (Analizar este
// pull request, #1149): shown at once, as the box sends one.
export async function sayInChat(item: string, me: string, mode: 'ask' | 'change', text: string): Promise<void> {
  const clientId = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const k = chatKey(item);
  queryClient.setQueryData<ChatView>(k, (c) => (c ? { ...c, messages: [...c.messages, pendingMessage(clientId, me, text, [])] } : c));
  try {
    await sendChat({ clientId, text, files: [], item, conversation: null, mode });
  } catch (e) {
    queryClient.setQueryData<ChatView>(k, (c) => (c ? { ...c, messages: c.messages.filter((m) => m.id !== clientId) } : c));
    throw e;
  } finally {
    void queryClient.invalidateQueries({ queryKey: k });
  }
}

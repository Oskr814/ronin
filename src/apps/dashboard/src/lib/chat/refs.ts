import { changed } from '@apps/dashboard/src/shell/state.js';
import { revealChat } from '@apps/dashboard/src/shell/state/chat.js';
import type { ChatRef, CommentRef } from '@apps/api/dashboard/chat/types.js';
import { previewLabel, previewTitle } from '@ui/components/conversation/preview-ref.js';

// What the person adds to the chat from the page (#1080): a comment with a
// click, lines by selecting them. Per item, until the message goes; a chip
// in the box each, and marked on the page. Hovering a chip lights it there.

export type { ChatRef, CommentRef };

const MAX = 20;
const added = new Map<string, ChatRef[]>();
let lit: string | null = null;

export function refKey(r: ChatRef): string {
  if (r.kind === 'comment') return `c:${r.id}`;
  if (r.kind === 'preview') return `p:${r.page}:${r.element?.selector ?? r.element?.label ?? ''}`;

  return `l:${r.path}:${r.from}-${r.to}`;
}

const base = (path: string) => path.split('/').at(-1) ?? path;
const lines = (from: number, to: number) => (from === to ? `${from}` : `${from}–${to}`);
const WHERE: Record<CommentRef['source'], string> = { thread: '', comment: 'comentario general', review: 'review' };

// «ana-qa · cart.ts:12», «ana-qa · comentario general», «cart.ts:10–12».
export function refLabel(r: ChatRef): string {
  if (r.kind === 'code') return `${base(r.path)}:${lines(r.from, r.to)}`;
  if (r.kind === 'preview') return previewLabel(r);

  const where = r.path ? `${base(r.path)}${r.line ? `:${r.line}` : ''}` : WHERE[r.source] || 'comentario';

  return `${r.author || 'alguien'} · ${where}`;
}

// What its chip shows on hover: the comment's text, or where the lines are.
export function refTitle(r: ChatRef): string {
  if (r.kind === 'comment') return r.said.at(-1)?.body ?? '';
  if (r.kind === 'preview') return previewTitle(r);

  return `${r.path}:${lines(r.from, r.to)}`;
}

export const chatRefs = (item: string | null): ChatRef[] => (item ? (added.get(item) ?? []) : []);

export const inChat = (item: string | null, key: string): boolean => chatRefs(item).some((r) => refKey(r) === key);

// What of the chat is on a file, and whether its chip is hovered: a file's card is drawn again when it changes.
export function chatMark(item: string | null, path: string): string {
  const here = chatRefs(item)
    .filter((r) => r.kind !== 'preview' && r.path === path)
    .map(refKey);

  return `${here.join(',')}|${lit && here.includes(lit) ? lit : ''}`;
}

// A line of the new side: in the chat, and lit.
export function lineMark(item: string | null, path: string, n: number | undefined): string {
  if (n === undefined) return '';

  const at = chatRefs(item).find((r) => r.kind === 'code' && r.path === path && n >= r.from && n <= r.to);
  if (!at) return '';

  return lit === refKey(at) ? ' inctx flash' : ' inctx';
}

export function setChatRefs(item: string | null, refs: ChatRef[]): void {
  if (!item) return;

  if (refs.length) added.set(item, refs.slice(-MAX));
  else added.delete(item);
  changed();
}

// Added, the chat shows and its box takes the focus: what's added is to ask about it.
export function addChatRef(item: string | null, ref: ChatRef): void {
  if (!item) return;

  const list = chatRefs(item);
  if (!list.some((r) => refKey(r) === refKey(ref))) setChatRefs(item, [...list, ref]);
  revealChat();
}

export function toggleChatRef(item: string | null, ref: ChatRef): void {
  const key = refKey(ref);
  if (inChat(item, key)) dropChatRef(item, key);
  else addChatRef(item, ref);
}

export function dropChatRef(item: string | null, key: string): void {
  setChatRefs(
    item,
    chatRefs(item).filter((r) => refKey(r) !== key),
  );
}

export const litRef = (): string | null => lit;

export function lightRef(key: string | null): void {
  if (lit === key) return;

  lit = key;
  changed();
}

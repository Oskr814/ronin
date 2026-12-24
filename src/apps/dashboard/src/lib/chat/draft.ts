import { changed } from '@apps/dashboard/src/shell/state.js';
import { revealChat } from '@apps/dashboard/src/shell/state/chat.js';
import { addChatRef, type ChatRef } from './refs.js';

// What's written in the chat's box, per conversation (the item, or
// 'workspace'), while the person is elsewhere; and what the page puts in it
// (#959): a suggested question of Archivos goes there, not sent, for the
// person to read it, change it and send it.

const drafts = new Map<string, string>();
let fills = 0;

export const chatDraft = (key: string): string => drafts.get(key) ?? '';

export function keepDraft(key: string, text: string): void {
  if (text) drafts.set(key, text);
  else drafts.delete(key);
}

// Changes each time the page puts something in a box: the box reads its draft again.
export const draftFills = (): number => fills;

// A message taken back to edit it (#1356), over what was written since.
export function returnToBox(key: string, text: string): void {
  const now = chatDraft(key).trim();
  keepDraft(key, [text, now].filter(Boolean).join('\n\n'));
  fills++;
  changed();
}

// `text` in the item's box, below what's already written, and its lines as a chip; the chat shows.
export function putInChat(item: string, text: string, ref?: ChatRef): void {
  const now = chatDraft(item).trimEnd();
  keepDraft(item, now ? `${now}\n\n${text}` : text);
  fills++;
  if (ref) addChatRef(item, ref);
  else revealChat();
  changed();
}

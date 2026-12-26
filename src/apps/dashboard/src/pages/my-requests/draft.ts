import { useSyncExternalStore } from 'react';

// What's written in a box of the role Pedidos (#1467), with its captures,
// by conversation, while the person is elsewhere in the page.

export interface Draft {
  text: string;
  images: string[];
}

const EMPTY: Draft = { text: '', images: [] };
const drafts = new Map<string, Draft>();
const listeners = new Set<() => void>();

const listen = (listener: () => void) => {
  listeners.add(listener);

  return () => void listeners.delete(listener);
};

export function keepDraft(key: string, draft: Draft): void {
  if (draft.text || draft.images.length) drafts.set(key, draft);
  else drafts.delete(key);
  listeners.forEach((listener) => listener());
}

const draftOf = (key: string): Draft => drafts.get(key) ?? EMPTY;

export const useDraft = (key: string): Draft => useSyncExternalStore(listen, () => draftOf(key));

export const MAX_IMAGES = 4;

// What a box had, which goes away.
export function takeDraft(key: string): Draft {
  const draft = draftOf(key);
  keepDraft(key, EMPTY);

  return draft;
}

// A message taken back, over what was written since.
export function returnToBox(key: string, sent: Draft): void {
  const now = draftOf(key);
  keepDraft(key, { text: [sent.text, now.text].filter(Boolean).join('\n\n'), images: [...sent.images, ...now.images].slice(0, MAX_IMAGES) });
}

import { useSyncExternalStore } from 'react';

// What the team writes on a spec's draft before sending it to ronin (#772):
// comments on a piece of a file, pending until they all go together as one
// message of the conversation. Kept in the page, per issue. On a PR's
// Archivos (#796) they go together too: as the person's review, and the
// questions and changes to ronin as well.

export type CommentKind = 'comment' | 'change' | 'ask';

export const KIND_LABEL: Record<CommentKind, string> = { comment: 'Comentario', change: 'Pedir un cambio', ask: 'Pregunta' };
export const KIND_HINT: Record<CommentKind, string> = {
  comment: 'Tu comentario sobre esta parte',
  change: 'Cómo debería quedar esta parte',
  ask: 'Qué quieres saber de esta parte: ronin responde sin cambiar nada si no hace falta',
};

// Where it is: a block of the rendered file (Vista), or a line (Código).
// On a PR, `line`: the line of the diff its comment goes on (`from`, the
// first of the lines selected, when they're several), when it's one
// (a block found in the file, a line picked in Código); without it, the whole file.
export type CommentAt = { mode: 'view'; block: number; line?: number } | { mode: 'code'; line: number; from?: number };

export interface DraftComment {
  id: number;
  file: string;
  at: CommentAt;
  // How the message names the place: «R1, en Requisitos», «línea 7».
  where: string;
  quote: string;
  kind: CommentKind;
  text: string;
  editing: boolean;
}

const byItem = new Map<string, DraftComment[]>();
const listeners = new Set<() => void>();
const EMPTY: DraftComment[] = [];
let next = 1;

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
function set(item: string, list: DraftComment[]): void {
  if (list.length) byItem.set(item, list);
  else byItem.delete(item);
  for (const fn of listeners) fn();
}

export function useDraftComments(item: string): DraftComment[] {
  return useSyncExternalStore(subscribe, () => byItem.get(item) ?? EMPTY);
}

export const draftComments = (item: string) => byItem.get(item) ?? EMPTY;

// A new one, being written; the one being written before, if empty, goes.
export function startComment(item: string, c: Omit<DraftComment, 'id' | 'text' | 'editing'>): void {
  const kept = draftComments(item)
    .filter((x) => !x.editing || x.text)
    .map((x) => ({ ...x, editing: false }));
  set(item, [...kept, { ...c, id: next++, text: '', editing: true }]);
}

export function updateComment(item: string, id: number, patch: Partial<Pick<DraftComment, 'text' | 'editing'>>): void {
  set(
    item,
    draftComments(item).map((x) => (x.id === id ? { ...x, ...patch } : patch.editing ? { ...x, editing: false } : x)),
  );
}

export function removeComment(item: string, id: number): void {
  set(
    item,
    draftComments(item).filter((x) => x.id !== id),
  );
}

export function clearComments(item: string): void {
  set(item, []);
}

// The ones ready to go: written, not being edited.
export const readyComments = (list: DraftComment[]) => list.filter((c) => !c.editing && c.text.trim());

// The message they make: each one with its file, its place, what it quotes
// and what's asked, for the agent and for whoever reads the conversation.
export function commentsMessage(list: DraftComment[]): string {
  const parts = list.map((c) => {
    const quote = c.quote
      .split('\n')
      .map((l) => `> ${l}`)
      .join('\n');
    // A blank line after the quote: otherwise Markdown takes what's asked as part of it.
    return [`**${KIND_LABEL[c.kind]}** · \`${c.file.split('/').pop()}\` · ${c.where}`, ...(c.quote ? [`${quote}\n`] : []), c.text.trim()].join('\n');
  });

  return [`Comentarios en el borrador (${list.length}):`, ...parts].join('\n\n');
}

// How a rendered block is named: its requirement (R3) when it has one, in the section it's under.
export function whereInView(block: Element): string {
  const req = /\bR\d+\b/.exec(block.textContent ?? '')?.[0];
  let section = '';
  for (let el: Element | null = block; el && !section; el = el.previousElementSibling ?? el.parentElement?.previousElementSibling ?? null) {
    if (/^H[1-6]$/.test(el.tagName)) section = el.textContent?.trim() ?? '';
  }
  if (/^H[1-6]$/.test(block.tagName)) return block.textContent?.trim() ?? 'el título';

  return req ? `${req}${section ? `, en ${section}` : ''}` : section || 'el principio';
}

// The lines of one side of a diff a comment can go on: the ones its hunks
// show (GitHub takes no other), from the patch.
export function diffLines(patch: string | undefined, side: 'LEFT' | 'RIGHT' = 'RIGHT'): Set<number> {
  const lines = new Set<number>();
  let left = 0;
  let right = 0;
  for (const l of (patch ?? '').split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (hunk) {
      left = Number(hunk[1]);
      right = Number(hunk[2]);
      continue;
    }
    if (l.startsWith('\\')) continue;
    if (l.startsWith('-')) {
      if (side === 'LEFT') lines.add(left);
      left++;
    } else if (l.startsWith('+')) {
      if (side === 'RIGHT') lines.add(right);
      right++;
    } else {
      lines.add(side === 'LEFT' ? left : right);
      left++;
      right++;
    }
  }

  return lines;
}

// Text without what Markdown adds around it: to find a rendered selection in the file.
const plain = (s: string) =>
  s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~#>|]/g, '')
    .replace(/^\s*(?:[-+]|\d+\.)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

// The line of the file a selection of its rendered view starts on, when it can be told.
export function lineOfQuote(text: string, quote: string): number | null {
  const first = plain(quote.split('\n').find((l) => l.trim()) ?? '');
  if (first.length < 3) return null;
  const lines = text.split('\n');
  const at = lines.findIndex((l) => plain(l).includes(first) || (first.length > 40 && plain(l).includes(first.slice(0, 40))));

  return at < 0 ? null : at + 1;
}

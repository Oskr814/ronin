import type { KeyboardEvent } from 'react';
import type { ChatView } from '@apps/dashboard/src/lib/chat/api.js';

// The skills of the chat with «/» (#1079): typed at the start of the box,
// they show above it and narrow as it's written; ↑ ↓ choose, Enter or a
// click takes one. Besides the skills of where the conversation is, what
// the person may ask of their own session: Compactar and Limpiar.

export type SessionAsk = 'compact' | 'fresh';

export interface SlashItem {
  name: string;
  description: string;
  // Only in Cambiar.
  changes?: boolean;
  // Not a skill: something asked of the session.
  ask?: SessionAsk;
}

export function slashItems(view: ChatView): SlashItem[] {
  const own: SlashItem[] = [];
  if (view.id && view.options.context.compact) own.push({ name: 'compact', description: 'Compactar: seguir con un resumen de lo anterior', ask: 'compact' });
  if (view.id && view.options.context.clear) own.push({ name: 'clear', description: 'Limpiar el contexto de ronin (la conversación queda)', ask: 'fresh' });

  return [...view.options.skills, ...own];
}

// The ones that match what's written, while it's only «/» and a name.
export function slashMatches(text: string, items: SlashItem[]): SlashItem[] | null {
  const typed = /^\/([\w-]*)$/.exec(text);
  if (!typed) return null;

  const word = typed[1]!.toLowerCase();

  return items.filter((s) => s.name.includes(word) || s.description.toLowerCase().includes(word));
}

// What a message that starts with «/name» asks for: the item, and the rest of its text.
export function slashOf(text: string, items: SlashItem[]): { item: SlashItem; rest: string } | null {
  const typed = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  const item = typed ? items.find((s) => s.name === typed[1]) : undefined;

  return item ? { item, rest: (typed![2] ?? '').trim() } : null;
}

// ↑ ↓ move, Enter takes it, Escape closes it: true when the key was the list's.
export function slashKey(e: KeyboardEvent, list: SlashItem[], at: number, move: (at: number) => void, pick: (item: SlashItem) => void): boolean {
  if (!list.length) return false;

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') move((at + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length);
  else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) pick(list[at] ?? list[0]!);
  else return false;

  e.preventDefault();

  return true;
}

export function SlashMenu({ list, at, onPick }: { list: SlashItem[]; at: number; onPick: (item: SlashItem) => void }) {
  if (!list.length) return null;

  return (
    <div className="cpop slash" role="listbox" aria-label="Skills">
      {list.map((s, i) => (
        <button key={s.name} type="button" role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(s)}>
          <span className="mono">/{s.name}</span>
          <span className="d">{s.description}</span>
          {s.changes && <span className="tag">cambia</span>}
        </button>
      ))}
    </div>
  );
}

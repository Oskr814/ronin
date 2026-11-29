import type { LinearPlanning } from '@apps/dashboard/src/shell/hooks.js';
import { created, editable, type Detail, type Field, type Form } from '@apps/dashboard/src/pages/meetings/model.js';

// What a proposal's notes have open, and how it shows a line in them.
export interface Cites {
  open: Record<string, boolean>;
  toggle(key: string): void;
  // Shows a line in the notes.
  toLine(line: number): void;
}

export const cycleName = (c: { name?: string; number: number }) => c.name || `Ciclo ${c.number}`;
export const arrow = (open: boolean | undefined) => <span className={`chev${open ? ' open' : ''}`}>▸</span>;

// Everything a proposal's parts need: the meeting, its review, and what's open.
export interface Ctx {
  d: Detail;
  f: Form;
  cites: Cites;
  // The repo's Linear team, if it has one.
  planning: LinearPlanning | null;
  setOn(id: string, on: boolean): void;
  setField(field: Field, id: string, value: string): void;
}

export const isOff = ({ d, f }: Ctx, id: string) => !created(d, id) && (editable(d) ? !f.on[id] : d.status === 'done' || d.status === 'discarded');
// Still being reviewed: it can be changed.
export const changing = ({ d }: Ctx, id: string) => editable(d) && !created(d, id);

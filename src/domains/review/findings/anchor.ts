import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { rowsOf, type Row } from '../present/diff.js';
import type { FindingSide } from './types.js';

// Where a finding sits in a PR's diff (#1149): the text of its first line
// anchors it, so a new head finds it again where that line went. The rows
// are the patches Archivos draws (present/diff.ts), so it lands where it's shown.

export type LineText = (path: string, side: FindingSide, line: number) => string | null;

// The text of a line of the diff, on one side: null if it isn't in it.
export function lineTextIn(files: ChangedFile[]): LineText {
  const rows = new Map<string, Row[]>();
  const rowsFor = (file: ChangedFile) => {
    const known = rows.get(file.path);
    if (known) return known;

    const made = rowsOf(file.patch);
    rows.set(file.path, made);

    return made;
  };

  return (path, side, line) => {
    const file = files.find((f) => f.path === path);
    if (!file) return null;

    const row = rowsFor(file).find((r) => (side === 'old' ? r.o : r.n) === line);

    return row ? row.text : null;
  };
}

export interface Anchor {
  side: FindingSide;
  lineFrom: number;
  lineTo: number;
  lineText: string;
}

// A line with fewer letters or digits than this (`}`, `return;`, `</div>`)
// says little on its own: more than one like it, and which is which can't
// be told.
const WEAK = 4;

const weak = (text: string) => (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < WEAK;

// Where the anchor's line is now in a file's rows: the line with the same
// text, keeping its height. At its same number first (nothing above it
// moved); else the nearest to where it was, unless the line is weak and
// there's more than one: then it isn't guessed. Null: its line changed,
// left the diff, or can't be told apart.
export function place(anchor: Anchor, rows: Row[]): { lineFrom: number; lineTo: number } | null {
  const at = (lineFrom: number) => ({ lineFrom, lineTo: lineFrom + (anchor.lineTo - anchor.lineFrom) });
  const same: number[] = [];
  for (const row of rows) {
    const n = anchor.side === 'old' ? row.o : row.n;
    if (n !== undefined && row.text === anchor.lineText) same.push(n);
  }

  if (same.includes(anchor.lineFrom)) return at(anchor.lineFrom);
  if (!same.length || (same.length > 1 && weak(anchor.lineText))) return null;

  const best = same.reduce((a, b) => (Math.abs(b - anchor.lineFrom) < Math.abs(a - anchor.lineFrom) ? b : a));

  return at(best);
}

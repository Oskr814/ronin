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

// Where the anchor's line is now in a file's rows: the line with the same
// text, the nearest to where it was if more than one, keeping its height.
// Null: its line changed or left the diff.
export function place(anchor: Anchor, rows: Row[]): { lineFrom: number; lineTo: number } | null {
  let best: number | null = null;
  for (const row of rows) {
    const n = anchor.side === 'old' ? row.o : row.n;
    if (n === undefined || row.text !== anchor.lineText) continue;
    if (best === null || Math.abs(n - anchor.lineFrom) < Math.abs(best - anchor.lineFrom)) best = n;
  }

  if (best === null) return null;

  return { lineFrom: best, lineTo: best + (anchor.lineTo - anchor.lineFrom) };
}

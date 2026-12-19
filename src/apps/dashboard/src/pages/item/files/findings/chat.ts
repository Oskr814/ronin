import { showDoc } from '@apps/dashboard/src/shell/state.js';
import type { FindingRef } from '@domains/chat/types.js';
import { hunksOf, type PrFile } from '../diff.js';
import type { Finding } from './model.js';

// A finding and the chat (#1149, part 3): added to the chat's box as a
// chip, with the lines of the diff around it; and a chip of the chat that
// goes to it in Archivos.

// Lines of the diff on each side of the finding's.
const AROUND = 3;

// The lines of its file's diff around the finding, as the diff shows them
// (+, - or a space before each); empty when its lines aren't in the diff.
export function aroundOf(file: PrFile | undefined, f: Pick<Finding, 'side' | 'lineFrom' | 'lineTo'>): string {
  for (const h of file ? hunksOf(file) : []) {
    const at = h.lines.findIndex((l) => (f.side === 'old' ? l.o : l.n) === f.lineFrom);
    if (at < 0) continue;

    const last = h.lines.findIndex((l) => (f.side === 'old' ? l.o : l.n) === f.lineTo);
    const rows = h.lines.slice(Math.max(0, at - AROUND), (last < at ? at : last) + AROUND + 1);

    return rows.map((l) => `${l.t === 'add' ? '+' : l.t === 'del' ? '-' : ' '}${l.text}`).join('\n');
  }

  return '';
}

// The chip it is in the chat's box: the API reads the rest from the finding kept.
export function findingRef(f: Finding, files: PrFile[]): FindingRef {
  const around = aroundOf(
    files.find((x) => x.path === f.path),
    f,
  );

  return {
    kind: 'finding',
    id: f.id,
    pr: f.pr,
    path: f.path,
    side: f.side,
    from: f.lineFrom,
    to: f.lineTo,
    finding: f.kind,
    title: f.title,
    text: f.text,
    ...(f.snippet ? { snippet: f.snippet } : {}),
    sha: f.seenSha,
    ...(around ? { around } : {}),
  };
}

// Going to a finding from the chat: Archivos opens and goes to it once its findings are read.
let jump: { key: string; id: string } | null = null;

export function showFinding(key: string, id: string): void {
  jump = { key, id };
  showDoc(key, 'files');
}

// The finding to go to on this page, if one was asked: taken once it's among `ids`, or forgotten if it isn't there.
export function takeFindingJump(key: string, ids: string[] | null): string | null {
  if (jump?.key !== key || ids === null) return null;

  const id = jump.id;
  jump = null;

  return ids.includes(id) ? id : null;
}

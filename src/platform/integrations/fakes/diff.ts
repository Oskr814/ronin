import type { ChangedFile } from '../contract/code-content.js';

// A unified diff of two texts, as a code host shows a file's (#970): the
// hunks with three lines of context around what changed. For the fake code
// host and the simulated GitHub, whose files are small: a plain LCS.

const CONTEXT = 3;

type Op = { kind: ' ' | '-' | '+'; text: string; a: number; b: number };

function linesOf(text: string | null): string[] {
  if (text === null || text === '') return [];

  return text.replace(/\n$/, '').split('\n');
}

// The edit script from a to b: each line kept, removed or added, with its
// number on each side (1-based; the side it isn't on, the one before it).
function editScript(a: string[], b: string[]): Op[] {
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) ops.push({ kind: ' ', text: a[i++]!, a: i, b: ++j });
    else if (i < a.length && (j === b.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) ops.push({ kind: '-', text: a[i++]!, a: i, b: j });
    else ops.push({ kind: '+', text: b[j++]!, a: i, b: j });
  }

  return ops;
}

// The hunks of the script: each change with its context, the ones close
// enough to share it merged.
function hunks(ops: Op[]): string {
  const changed = ops.map((op, i) => (op.kind === ' ' ? -1 : i)).filter((i) => i >= 0);
  const groups: Array<[number, number]> = [];
  for (const i of changed) {
    const last = groups.at(-1);
    if (last && i - last[1] <= CONTEXT * 2 + 1) last[1] = i;
    else groups.push([i, i]);
  }

  return groups
    .map(([first, last]) => {
      const slice = ops.slice(Math.max(0, first - CONTEXT), Math.min(ops.length, last + CONTEXT + 1));
      const aLines = slice.filter((op) => op.kind !== '+').length;
      const bLines = slice.filter((op) => op.kind !== '-').length;
      const aStart = aLines ? slice.find((op) => op.kind !== '+')!.a : slice[0]!.a;
      const bStart = bLines ? slice.find((op) => op.kind !== '-')!.b : slice[0]!.b;

      return [`@@ -${aStart},${aLines} +${bStart},${bLines} @@`, ...slice.map((op) => `${op.kind}${op.text}`)].join('\n');
    })
    .join('\n');
}

// How a file went from `before` to `after` (null: not there).
export function fileDiff(path: string, before: string | null, after: string | null): ChangedFile | null {
  if (before === after) return null;

  const ops = editScript(linesOf(before), linesOf(after));
  const status = before === null ? 'added' : after === null ? 'removed' : 'modified';
  const patch = hunks(ops);

  return {
    path,
    status,
    additions: ops.filter((op) => op.kind === '+').length,
    deletions: ops.filter((op) => op.kind === '-').length,
    ...(patch ? { patch } : {}),
  };
}

// Every file that differs between two trees, by path.
export function treeDiff(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): ChangedFile[] {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();

  return paths.flatMap((path) => fileDiff(path, before.get(path) ?? null, after.get(path) ?? null) ?? []);
}

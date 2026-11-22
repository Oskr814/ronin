import type { PrFile } from '@platform/github/github.js';
import { isCode, isCommentLine, rowsOf, type Row } from './diff.js';

// What the present-pr skill writes (#479), checked against the diff it
// presents before anyone sees it: each part points at lines that are in the
// diff, at code and not only at comments, without overlapping the parts
// before it in its file. What doesn't hold is dropped and said, never moved
// by guessing. Then how much of the changed code the parts explain: added
// and removed lines with code on them, a removed line explained with what
// replaced it.

export const KINDS = ['decision', 'alternative', 'risk', 'parameter', 'test', 'untested'] as const;
export type PartKind = (typeof KINDS)[number];

export const LIMITS = { summary: 6, parts: 400, questions: 3 };
const MAX = { summary: 1500, name: 100, text: 2500, question: 300, answer: 2000 };

export interface Question {
  question: string;
  answer: string;
}

export interface Part {
  // The lines, in the new file; `old`: in the old one (code only removed).
  from: number;
  to: number;
  old?: boolean;
  name: string;
  text: string;
  // An important one, and what kind of thing it is.
  kind?: PartKind;
  questions?: Question[];
}

// Lines no part explains, as ranges, on the side they're on.
export interface Uncovered {
  from: number;
  to: number;
  old?: boolean;
}

export interface PresentedFile {
  path: string;
  summary: string;
  parts: Part[];
  uncovered: Uncovered[];
  // Changed lines with code on them, and how many of them the parts explain.
  lines: number;
  covered: number;
}

export interface Presentation {
  summary: string[];
  // In the order the walk tells them: the skill's, then any it left out.
  files: PresentedFile[];
  lines: number;
  covered: number;
  // What was dropped and why, for the log and a second pass.
  dropped: string[];
}

const text = (value: unknown, max: number): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
};
const list = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)) : [];

const lineOf = (row: Row, old: boolean) => (old ? row.o : row.n);

// The rows a part covers on its side: null when its lines aren't all in one hunk of the diff.
function partRows(rows: Row[], from: number, to: number, old: boolean): Row[] | null {
  const on = rows.filter((r) => {
    const l = lineOf(r, old);
    return l !== undefined && l >= from && l <= to;
  });
  if (on.length !== to - from + 1) return null;
  return new Set(on.map((r) => r.hunk)).size === 1 ? on : null;
}

function parseQuestions(value: unknown): Question[] {
  return list(value)
    .slice(0, LIMITS.questions)
    .map((q) => ({ question: text(q.question, MAX.question), answer: text(q.answer, MAX.answer) }))
    .filter((q) => q.question && q.answer);
}

// A file's coverage: the lines with code that no part explains, as ranges.
export function coverage(file: PrFile, parts: Part[]): Pick<PresentedFile, 'uncovered' | 'lines' | 'covered'> {
  const rows = rowsOf(file.patch);
  const inPart = (row: Row) =>
    parts.some((p) => {
      const l = lineOf(row, Boolean(p.old));
      return l !== undefined && l >= p.from && l <= p.to;
    });
  // The blocks whose added lines a part explains: their removed lines are explained with them.
  const replaced = new Set(rows.filter((r) => r.t === 'add' && inPart(r)).map((r) => r.block));
  const uncovered: Uncovered[] = [];
  let lines = 0;
  let covered = 0;
  for (const row of rows) {
    if (!isCode(file.path, row)) continue;
    lines++;
    if (inPart(row) || (row.t === 'del' && replaced.has(row.block))) {
      covered++;
      continue;
    }
    const old = row.t === 'del';
    const line = lineOf(row, old)!;
    // Consecutive on the same side, as one range.
    const last = uncovered.at(-1);
    if (last && Boolean(last.old) === old && last.to === line - 1) last.to = line;
    else uncovered.push({ from: line, to: line, ...(old ? { old: true } : {}) });
  }
  return { uncovered, lines, covered };
}

// `files`: the PR's, as GitHub gives them at the presented head.
export function parsePresentation(raw: string, files: PrFile[]): Presentation {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('el resultado no es un objeto JSON');
  const r = parsed as Record<string, unknown>;
  const dropped: string[] = [];
  const summary = (Array.isArray(r.summary) ? r.summary : [r.summary])
    .map((s) => text(s, MAX.summary))
    .filter(Boolean)
    .slice(0, LIMITS.summary);
  const byPath = new Map(files.map((f) => [f.path, f]));
  const out: PresentedFile[] = [];
  const seen = new Set<string>();
  let total = 0;

  for (const x of list(r.files)) {
    const path = typeof x.path === 'string' ? x.path : '';
    const file = byPath.get(path);
    if (!file || seen.has(path)) {
      dropped.push(`archivo "${path || '(sin ruta)'}": ${file ? 'repetido' : 'el pull request no lo cambia'}`);
      continue;
    }
    seen.add(path);
    const rows = rowsOf(file.patch);
    const candidates: Array<Part & { at: number }> = [];
    for (const p of list(x.parts)) {
      const name = text(p.name, MAX.name);
      const where = `${path} ${String(p.from)}–${String(p.to)}${p.old === true ? ' (antes)' : ''}`;
      const from = Number(p.from);
      const to = p.to === undefined ? from : Number(p.to);
      const old = p.old === true;
      const body = text(p.text, MAX.text);
      if (!name || !body) {
        dropped.push(`parte ${where}: sin nombre o sin texto`);
        continue;
      }
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
        dropped.push(`parte "${name}" en ${where}: líneas inválidas`);
        continue;
      }
      const on = partRows(rows, from, to, old);
      if (!on) {
        dropped.push(`parte "${name}" en ${where}: esas líneas no están juntas en el diff`);
        continue;
      }
      if (on.every((row) => row.text.trim() === '' || isCommentLine(path, row.text))) {
        dropped.push(`parte "${name}" en ${where}: solo resalta comentarios o líneas en blanco`);
        continue;
      }
      const kind = KINDS.find((k) => k === p.kind);
      const questions = parseQuestions(p.questions);
      candidates.push({
        from,
        to,
        ...(old ? { old: true } : {}),
        name,
        text: body,
        ...(kind ? { kind } : {}),
        ...(questions.length ? { questions } : {}),
        at: rows.indexOf(on[0]),
      });
    }
    // In the file's order; one that overlaps a part before it, out.
    const parts: Part[] = [];
    for (const { at: _at, ...p } of candidates.sort((a, b) => a.at - b.at)) {
      const clash = parts.find((q) => Boolean(q.old) === Boolean(p.old) && q.from <= p.to && p.from <= q.to);
      if (clash) {
        dropped.push(`parte "${p.name}" en ${path} ${p.from}–${p.to}: se solapa con "${clash.name}"`);
        continue;
      }
      if (total >= LIMITS.parts) {
        dropped.push(`parte "${p.name}" en ${path}: pasa de ${LIMITS.parts} partes`);
        continue;
      }
      total++;
      parts.push(p);
    }
    out.push({ path, summary: text(x.summary, MAX.summary), parts, ...coverage(file, parts) });
  }
  // The files it left out still count: at the end, with nothing explained.
  for (const file of files) if (!seen.has(file.path)) out.push({ path: file.path, summary: '', parts: [], ...coverage(file, []) });
  return { summary, files: out, lines: out.reduce((s, f) => s + f.lines, 0), covered: out.reduce((s, f) => s + f.covered, 0), dropped };
}

// What's still missing, as the second pass is told: by file, its ranges.
export function missingLines(p: Presentation): string {
  return p.files
    .filter((f) => f.uncovered.length)
    .map((f) => `${f.path}: ${f.uncovered.map((u) => `${u.from === u.to ? u.from : `${u.from}–${u.to}`}${u.old ? ' (antes)' : ''}`).join(', ')}`)
    .join('\n');
}

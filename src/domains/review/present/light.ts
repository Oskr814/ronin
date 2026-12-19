import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { isCode, rowsOf } from './diff.js';
import { gravity, kindOf } from '../findings/types.js';
import { CATEGORIES, type Category, type Finding, type Presentation, type PresentedFile, type Suggested } from './types.js';

// What the companion answers when asked to present its PR (#898, part 3),
// checked against the diff before anyone sees it. Lenient: a file the PR
// doesn't change, or a finding's lines that aren't in the diff, are
// dropped and said; nothing else is required. Which files are trivial is
// the diff's, not the agent's. The findings (#1149) go from the gravest,
// up to LIMITS.findings, each with the piece of its line it's about.

export const LIMITS = { summary: 3, findings: 8, questions: 5 };
const MAX = { summary: 1200, fileSummary: 400, title: 120, text: 1200, question: 300, snippet: 300 };

// Fewer changed lines with code than this, and a file is trivial.
export const TRIVIAL_LINES = 4;

const IMPORT = /^\s*(import\b|export\s+(\*|\{[^}]*\})\s+from\b|from\s+\S+\s+import\b|using\s+[\w.]+;|require\(|const\s+\w+\s*=\s*require\()/;

const text = (value: unknown, max: number): string => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();

  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
};
const list = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)) : [];

// Only imports changed, or a handful of lines: folded with the rest.
export function isTrivial(file: ChangedFile): boolean {
  if (!file.patch) return false;

  const code = rowsOf(file.patch).filter((row) => isCode(file.path, row));

  return code.length < TRIVIAL_LINES || code.every((row) => IMPORT.test(row.text));
}

// The JSON object in a reply: bare, or in a ```json fence, or between the first { and the last }.
export function jsonOf(reply: string): unknown {
  const fenced = /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(reply)?.[1];
  const raw = fenced ?? reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1);
  if (!raw.trim()) throw new Error('la respuesta no trae un objeto JSON');

  return JSON.parse(raw);
}

// Lines on one side of the file's diff, all of them: else none.
function linesIn(file: ChangedFile, from: unknown, to: unknown, old: boolean): { from: number; to: number } | null {
  const a = Number(from);
  const b = to === undefined ? a : Number(to);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a) return null;

  const on = new Set(rowsOf(file.patch).map((r) => (old ? r.o : r.n)));
  for (let n = a; n <= b; n++) if (!on.has(n)) return null;

  return { from: a, to: b };
}

// The piece of the line a finding is about, as written on it: else none, and the whole line.
function snippetOn(file: ChangedFile, line: number, old: boolean, value: unknown): { snippet?: string; wrong: boolean } {
  if (value === undefined || value === null || value === '') return { wrong: false };

  const snippet = typeof value === 'string' ? value.trim() : '';
  const row = rowsOf(file.patch).find((r) => (old ? r.o : r.n) === line);
  if (!snippet || snippet.length > MAX.snippet || !row?.text.includes(snippet)) return { wrong: true };

  return { snippet, wrong: false };
}

// `covered`: the answer to a question (#1149, part 5) may mark what the code covers.
export function parseLight(reply: string, files: ChangedFile[], opts: { covered?: boolean } = {}): Presentation {
  const parsed = jsonOf(reply);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('el resultado no es un objeto JSON');

  const r = parsed as Record<string, unknown>;
  const dropped: string[] = [];
  const byPath = new Map(files.map((f) => [f.path, f]));
  const summary = (Array.isArray(r.summary) ? r.summary : [r.summary])
    .map((s) => text(s, MAX.summary))
    .filter(Boolean)
    .slice(0, LIMITS.summary);

  const told = new Map<string, { category: Category; summary: string }>();
  for (const x of list(r.files)) {
    const path = typeof x.path === 'string' ? x.path : '';
    if (!byPath.has(path)) {
      dropped.push(`archivo "${path || '(sin ruta)'}": el pull request no lo cambia`);
      continue;
    }
    if (told.has(path)) continue;

    told.set(path, { category: CATEGORIES.find((c) => c === x.category) ?? 'other', summary: text(x.summary, MAX.fileSummary) });
  }
  const presented: PresentedFile[] = files.map((f) => {
    const said = told.get(f.path);

    return {
      path: f.path,
      category: said?.category ?? 'other',
      summary: said?.summary ?? '',
      trivial: isTrivial(f),
      additions: f.additions,
      deletions: f.deletions,
    };
  });
  const order = (f: PresentedFile) => CATEGORIES.indexOf(f.category);
  const sorted = presented.map((f, i) => ({ f, i })).sort((a, b) => order(a.f) - order(b.f) || a.i - b.i);

  const findings: Finding[] = [];
  for (const x of list(r.findings)) {
    const path = typeof x.path === 'string' ? x.path : '';
    const file = byPath.get(path);
    const title = text(x.title, MAX.title);
    const body = text(x.text, MAX.text);
    const kind = kindOf(x.kind);
    if (!file || !title || !body || !kind) {
      dropped.push(`hallazgo "${title || '(sin título)'}": ${!file ? 'su archivo no está en el pull request' : 'le falta el título, el texto o el tipo'}`);
      continue;
    }
    // What the code covers is marked in the answer to a question, not here.
    if (kind === 'covered' && !opts.covered) {
      dropped.push(`hallazgo "${title}": «abordado» no es un hallazgo`);
      continue;
    }

    const old = x.old === true;
    const lines = x.from === undefined ? null : linesIn(file, x.from, x.to, old);
    if (x.from !== undefined && !lines) dropped.push(`hallazgo "${title}": sus líneas no están en el diff, queda en el archivo`);

    const { snippet, wrong } = lines ? snippetOn(file, lines.from, old, x.snippet) : { wrong: false };
    if (wrong && lines) dropped.push(`hallazgo "${title}": su fragmento no está en la línea ${lines.from}, queda la línea entera`);

    findings.push({
      path,
      ...(lines ? { ...lines, ...(old ? { old: true } : {}) } : {}),
      ...(snippet ? { snippet } : {}),
      kind,
      title,
      text: body,
      // About what the person asked to look at (#1149, part 3).
      ...(x.focus === true ? { focus: true } : {}),
    });
  }

  // The gravest first, in the agent's order within a kind; the rest past the cap go.
  const ranked = findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => gravity(a.f.kind) - gravity(b.f.kind) || a.i - b.i)
    .map((s) => s.f);
  for (const f of ranked.slice(LIMITS.findings)) dropped.push(`hallazgo "${f.title}": pasa del tope de ${LIMITS.findings}`);

  const questions: Suggested[] = [];
  for (const x of list(r.questions)) {
    const path = typeof x.path === 'string' ? x.path : '';
    const file = byPath.get(path);
    const question = text(x.question, MAX.question);
    if (!file || !question) continue;

    const lines = x.from === undefined ? null : linesIn(file, x.from, x.to, false);
    if (questions.length < LIMITS.questions) questions.push({ question, path, ...(lines ?? {}) });
  }

  return { summary, files: sorted.map((s) => s.f), findings: ranked.slice(0, LIMITS.findings), questions, dropped };
}

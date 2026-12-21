import type { Line } from '../diff.js';
import { isDone, type Finding } from './model.js';

// Where a finding is underlined on its line (#1149, part 2): its piece of
// code (`snippet`) where it's in the line; without one, or if the line no
// longer has it, the whole line without its indentation.

export interface Mark {
  from: number;
  to: number;
  finding: Finding;
}

export function spanIn(text: string, snippet: string | null): [number, number] {
  const at = snippet ? text.indexOf(snippet) : -1;
  if (snippet && at >= 0) return [at, at + snippet.length];

  const lead = text.length - text.trimStart().length;

  return [lead, Math.max(lead, text.trimEnd().length)];
}

// The findings on a line of the diff: a new-side one on a line of the new
// file (added or unchanged), an old-side one on a deleted line. Side by side,
// an unchanged line is drawn twice: each cell takes only its side's.
export function findingsOn(list: Finding[] | undefined, l: Line, cell: 'LEFT' | 'RIGHT' | 'both'): Finding[] {
  if (!list?.length) return [];

  return list.filter((f) =>
    f.side === 'new' ? l.t !== 'del' && l.n === f.lineFrom && cell !== 'LEFT' : l.t !== 'add' && l.o === f.lineFrom && (l.t === 'del' || cell !== 'RIGHT'),
  );
}

// A line's marks, without overlapping: the first one (by where it starts) wins.
export function marksOf(text: string, findings: Finding[]): Mark[] {
  const all = findings.map((finding) => {
    const [from, to] = spanIn(text, finding.snippet);

    return { from, to, finding };
  });
  const out: Mark[] = [];
  for (const m of all.sort((a, b) => a.from - b.from)) if (m.to > m.from && (!out.length || m.from >= out[out.length - 1].to)) out.push(m);

  return out;
}

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#x27;' })[c]!);

// The classes of a finding's underline: its kind, and how it's seen.
export const markClass = (f: Finding) => `fx fxk-${f.kind}${isDone(f) ? ' done' : ''}${f.status === 'stale' ? ' stale' : ''}`;

// A line's HTML (its colors, syntax.ts, or its text escaped) with each mark's
// characters in a span of their own. The colors' spans may cross a
// mark's edges: they're closed before it and opened again inside it, and
// the other way round at its end, so the mark is one element.
export function markHtml(html: string, marks: Mark[]): string {
  if (!marks.length) return html;

  const open: string[] = [];
  let out = '';
  let pos = 0;
  let k = 0;
  let inside = false;
  const closeAll = () => '</span>'.repeat(open.length);
  const reopen = () => open.join('');
  const edge = () => {
    const m = marks[k];
    if (!m) return;

    if (!inside && pos === m.from) {
      out += `${closeAll()}<span class="${markClass(m.finding)}" id="fx-${m.finding.id}" data-fx="${m.finding.id}" tabindex="0">${reopen()}`;
      inside = true;
    }
    if (inside && pos === m.to) {
      out += `${closeAll()}</span>${reopen()}`;
      inside = false;
      k += 1;
      edge();
    }
  };
  for (const part of html.split(/(<span[^>]*>|<\/span>|&[#\w]+;)/)) {
    if (!part) continue;

    if (part.startsWith('<span')) {
      open.push(part);
      out += part;
      continue;
    }
    if (part === '</span>') {
      open.pop();
      out += part;
      continue;
    }
    // Text: an entity is one character (as indexOf counts them); plain text, one at a time.
    const chars = part.startsWith('&') ? [part] : part.split('');
    for (const c of chars) {
      edge();
      out += c;
      pos += 1;
    }
  }
  edge();
  if (inside) out += `${closeAll()}</span>${reopen()}`;

  return out;
}

import type { ChangedFile } from '@platform/integrations/contract/code-content.js';

// A PR's patches as rows (#479): what the agent reads numbered, where a
// finding's lines are checked, and what tells a trivial file. The same
// patches Archivos draws (GitHub's), so a finding lands where it's shown.

export interface Row {
  t: 'add' | 'del' | 'eq';
  // Its number in the old file (o) and in the new one (n).
  o?: number;
  n?: number;
  text: string;
  // Its hunk, and its change block: the run of added and removed lines it's in.
  hunk: number;
  block?: number;
}

export function rowsOf(patch: string | undefined): Row[] {
  const rows: Row[] = [];
  let hunk = -1;
  let block = -1;
  let inBlock = false;
  let o = 0;
  let n = 0;
  for (const raw of (patch ?? '').split('\n')) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (head) {
      o = Number(head[1]);
      n = Number(head[2]);
      hunk++;
      inBlock = false;
      continue;
    }
    if (hunk < 0 || raw.startsWith('\\')) continue;
    const text = raw.slice(1);
    if (raw[0] === '+' || raw[0] === '-') {
      if (!inBlock) block++;
      inBlock = true;
      rows.push(raw[0] === '+' ? { t: 'add', n: n++, text, hunk, block } : { t: 'del', o: o++, text, hunk, block });
    } else {
      inBlock = false;
      rows.push({ t: 'eq', o: o++, n: n++, text, hunk });
    }
  }
  return rows;
}

// Comments by the file's extension; a file not listed has none (Markdown,
// plain text: every line of it says something).
const SLASH = /\.(ts|tsx|js|jsx|mjs|cjs|cs|java|kt|kts|go|rs|c|h|cc|cpp|hpp|swift|scala|dart|php|css|scss|less|groovy|proto)$/i;
const HASH =
  /(\.(ya?ml|sh|bash|zsh|py|rb|toml|conf|ini|cfg|r|pl|tf|env|properties)|(^|\/)(Dockerfile[^/]*|Makefile|\.env[^/]*|\.gitignore|\.dockerignore|Gemfile|Procfile))$/i;
const DASH = /\.(sql|lua|hs)$/i;
const MARKUP = /\.(html?|xml|vue|svelte|svg|xaml|csproj|props|targets|config)$/i;

export function isCommentLine(path: string, text: string): boolean {
  const t = text.trim();
  if (SLASH.test(path)) return /^(\/\/|\/\*|\*\/|\*\s|\*$)/.test(t);
  if (HASH.test(path)) return t.startsWith('#') && !t.startsWith('#!');
  if (DASH.test(path)) return t.startsWith('--');
  if (MARKUP.test(path)) return /^<!--.*-->$/.test(t) || t.startsWith('<!--') || t.endsWith('-->');
  return false;
}

// A changed line that counts: added or removed, with code on it.
export const isCode = (path: string, row: Row) => row.t !== 'eq' && row.text.trim() !== '' && !isCommentLine(path, row.text);

// The diff the agent reads: each file with its status, then its hunks, each
// line with its old and new number. The parts it writes point at these numbers.
export function numberedDiff(files: ChangedFile[]): string {
  const out: string[] = [];
  for (const file of files) {
    out.push(`### ${file.path}${file.previousPath ? ` (antes ${file.previousPath})` : ''} — ${file.status}, +${file.additions} −${file.deletions}`);
    if (!file.patch) {
      out.push('(GitHub no muestra su diff: binario o demasiado grande)', '');
      continue;
    }
    let hunk = -1;
    for (const row of rowsOf(file.patch)) {
      if (row.hunk !== hunk) {
        hunk = row.hunk;
        out.push('@@');
      }
      const o = row.o !== undefined ? String(row.o) : '';
      const n = row.n !== undefined ? String(row.n) : '';
      out.push(`${o.padStart(5)} ${n.padStart(5)} ${row.t === 'add' ? '+' : row.t === 'del' ? '-' : ' '}│${row.text}`);
    }
    out.push('');
  }
  return out.join('\n');
}

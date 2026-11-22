import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import scss from 'highlight.js/lib/languages/scss';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import yaml from 'highlight.js/lib/languages/yaml';
import type { Line } from './diff.js';

// The colors of a diff's code (#657), in Archivos only: this file goes in
// its chunk (shell/lazy.ts), never in what opens the dashboard. Only these
// languages; any other file is shown as before, plain.
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('css', css);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('python', python);
hljs.registerLanguage('ruby', ruby);
hljs.registerLanguage('scss', scss);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('yaml', yaml);

const BY_EXTENSION: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  json: 'json',
  css: 'css',
  scss: 'scss',
  sql: 'sql',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  mdx: 'markdown',
  py: 'python',
  rb: 'ruby',
  rake: 'ruby',
  gemspec: 'ruby',
  ru: 'ruby',
};
const BY_NAME: Record<string, string> = { Gemfile: 'ruby', Rakefile: 'ruby' };

// The language of a file, by its name; null for one without colors.
export function languageOf(path: string): string | null {
  const name = path.split('/').pop() ?? '';
  if (BY_NAME[name]) return BY_NAME[name];
  const dot = name.lastIndexOf('.');
  return dot > 0 ? (BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null) : null;
}

// Each side's lines, colored as one piece of code (a string or a comment
// that goes on for lines keeps its color), then split back into lines.
// By side and number: `o12` for the old file's line 12, `n12` for the new
// one's. An unchanged line is in both, and goes by its new number. Empty
// for a file without colors. The HTML is highlight.js's: the code escaped,
// in spans that only carry a class.
export function highlightLines(path: string, lines: Line[]): Map<string, string> {
  const language = languageOf(path);
  const out = new Map<string, string>();
  if (!language) return out;
  const sides: Array<[string, Line[]]> = [
    ['o', lines.filter((l) => l.t === 'del')],
    ['n', lines.filter((l) => l.t !== 'del')],
  ];
  for (const [side, of] of sides) {
    if (!of.length) continue;
    const html = hljs.highlight(of.map((l) => l.text).join('\n'), { language, ignoreIllegals: true }).value;
    splitLines(html).forEach((line, i) => {
      const l = of[i]!;
      out.set(`${side}${side === 'o' ? l.o : l.n}`, line);
    });
  }
  return out;
}

// highlight.js's HTML, one piece per line: a span still open at the end of
// a line is closed there and opened again on the next one.
export function splitLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let current = '';
  for (const part of html.split(/(<span[^>]*>|<\/span>|\n)/)) {
    if (part === '\n') {
      lines.push(current + '</span>'.repeat(open.length));
      current = open.join('');
    } else if (part.startsWith('<span')) {
      open.push(part);
      current += part;
    } else if (part === '</span>') {
      open.pop();
      current += part;
    } else current += part;
  }
  lines.push(current + '</span>'.repeat(open.length));
  return lines;
}

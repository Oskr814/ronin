import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import type { Plugin } from 'vite';

// `virtual:ui-texts`: every text written in the code of the dashboard and
// its API. The screenshot of a report keeps those and replaces any other
// text (shell/report/capture): what isn't in this public code is somebody's data.

export interface UiTexts {
  // Whole texts.
  literals: string[];
  // Those with something in the middle, by their fixed pieces: `Parte ${n} de ${m}`.
  templates: string[][];
}

const ID = 'virtual:ui-texts';
const RESOLVED = `\0${ID}`;
// With fewer letters, the fixed part of a template says nothing: it would match anything.
const MIN_LETTERS = 5;

const spaced = (text: string) => text.replace(/\s+/g, ' ');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return ['__tests__', 'vendor', 'node_modules'].includes(entry.name) ? [] : sources(path);

    return /\.tsx?$/.test(entry.name) && !/\.(test|fixture)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

export function textsIn(files: Array<{ name: string; text: string }>): UiTexts {
  const literals = new Set<string>();
  const templates = new Map<string, string[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) literals.add(jsxText(node.text));
    else if (ts.isStringLiteralLike(node) && !ts.isImportDeclaration(node.parent)) literals.add(spaced(node.text).trim());
    else if (ts.isTemplateExpression(node)) {
      const pieces = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].map(spaced);
      if (pieces.join('').replace(/\P{L}/gu, '').length >= MIN_LETTERS) templates.set(pieces.join('\0'), pieces);
    }
    ts.forEachChild(node, visit);
  };
  for (const { name, text } of files)
    visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  literals.delete('');

  return { literals: [...literals].sort(), templates: [...templates.values()] };
}

// As the page shows it: with its entities.
const ENTITIES: Record<string, string> = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"' };
const jsxText = (text: string) => spaced(text.replace(/&\w+;/g, (e) => ENTITIES[e] ?? e)).trim();

export function uiTexts(roots: string[]): Plugin {
  return {
    name: 'ui-texts',
    resolveId: (source) => (source === ID ? RESOLVED : null),
    load(id) {
      if (id !== RESOLVED) return null;
      const files = roots.flatMap(sources).map((name) => ({ name, text: readFileSync(name, 'utf8') }));

      // As a string: the browser parses it faster than an object written in the code.
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(textsIn(files)))});`;
    },
  };
}

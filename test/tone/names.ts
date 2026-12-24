import { readFileSync } from 'node:fs';
import ts from 'typescript';

// ronin's name in the prose of a file's strings (#1347). Not prose: what's
// inside backticks or a hidden comment, a branch, a check, a file or a key
// (`ronin/review`, `ronin.app.json`, `ronin:portal`), and what goes to the
// log. A string that isn't written to a repository carries `// tone: keep`
// on the line before it.

const KEEP = /\/\/\s*tone: keep\b/;
const NAME = /(?<![\w/.:@-])ronin(?![\w/:-]|\.\w)/i;

const clean = (text: string) =>
  text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ');

const isLog = (node: ts.Node): boolean => ts.isCallExpression(node) && /^log\.\w+$/.test(node.expression.getText());

export function namesIn(text: string): string[] {
  const source = ts.createSourceFile('x.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = text.split('\n');
  const found: string[] = [];

  const check = (node: ts.Node, value: string) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
    // A single word is a key ('ronin', who wrote a message), not a text.
    if (!/\s/.test(value.trim()) || KEEP.test(lines[line - 1] ?? '')) return;
    if (NAME.test(clean(value))) found.push(`${line + 1}: ${value.trim().replace(/\s+/g, ' ').slice(0, 120)}`);
  };

  const visit = (node: ts.Node): void => {
    if (isLog(node) || ts.isImportDeclaration(node)) return;

    if (ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) check(node, node.text);
    else if (ts.isTemplateExpression(node)) check(node, [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join('…'));
    ts.forEachChild(node, visit);
  };

  visit(source);

  return found;
}

export const namesInFile = (path: string) => namesIn(readFileSync(path, 'utf8'));

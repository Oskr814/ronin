import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

// The tone of what ronin writes (#611, AGENTS.md «El tono»): «tú», never the
// voseo; whole words, never abbreviated; and what an integration names (a
// pull request, a merge request) taken from its vocabulary, not written by
// hand in the dashboard or the portal. And «parte», never «slice», which is
// the code's name for it (#1208). This finds what breaks it in the text
// a person reads: the strings and the JSX of src/ (the dashboard, the
// portal, the API's messages, what ronin writes on GitHub, the logs), what
// the scripts of scripts/ print, AGENTS.md and the documentation site's
// pages. The agents' prompts talk to Claude, not to a person: they're left
// out.
//
// It's a heuristic, not a grammar: a string counts when it reads as Spanish
// prose (it has a space and a common Spanish word), and what's inside
// backticks, a ${…}, a URL or a path isn't prose. What it can't tell apart
// is listed by hand below.

export type Kind = 'voseo' | 'abreviatura' | 'pull request' | 'slice';

export interface Finding {
  file: string;
  line: number;
  kind: Kind;
  word: string;
}

// Words that end like the voseo and aren't it.
const NOT_VOSEO = new Set([
  'qué',
  'está',
  'esté',
  'estés',
  'más',
  'después',
  'además',
  'demás',
  'atrás',
  'detrás',
  'jamás',
  'través',
  'revés',
  'porqué',
  'ahí',
  'así',
  'sí',
  'aquí',
  'allí',
  'allá',
  'sé',
  'dé',
  'quizá',
  'caché',
  'café',
  'menú',
  'hará',
  'habrá',
  'llegará',
  'verá',
  'podrá',
  'tendrá',
  'será',
  'estará',
  'quedará',
  'inglés',
  'francés',
  'país',
  'interés',
  'japonés',
  'portugués',
]);

// The voseo's imperative of -er and -ir verbs ends like the first person of
// the past (abrí: «abre» and «abrí el pull request»). ronin talks about what
// it did in the first person, on GitHub and in its logs; the dashboard,
// the portal, the site, the scripts and AGENTS.md never do. So these count
// only there.
const FIRST_PERSON_TOO = /[íé]$/;
const NO_FIRST_PERSON = /^(src\/apps\/(dashboard|portal)\/|docs\/site\/|scripts\/|AGENTS\.md$)/;
// Words of the first person that also end in -é or -í, wherever they are.
const FIRST_PERSON = new Set([
  'envié',
  'cambié',
  'descarté',
  'avisé',
  'encontré',
  'intenté',
  'bajé',
  'entendí',
  'decidí',
  'construí',
  'leí',
  'creí',
  'creé',
  'mergeé',
]);

// The voseo's imperative with a pronoun, which has no accent: the ones
// ronin has used.
const VOSEO_WITH_PRONOUN =
  /^(respald|fij|destrab|aprob|sum|resolv|ped|cerr|coment|marc|mencion|invit|mand|borr|restaur|expon|baj|respond|asign|dej|avis|mov|present|cambi|sac|cre|prob|us|abr|elegi|escrib|mir|guard|pas|agreg|arm|copi|peg|corr|pon|hac|decid|activ|desactiv|configur|reinici|levant|prend|apag|instal|actualiz|revis|abrí|cancel|complet)(a|e|i)(lo|la|los|las|le|les|me|nos|selo|sela)$/;
const VOSEO_EXTRA = new Set(['vos', 'acá', 'fijate', 'acordate', 'andá', 'dale', 'decime', 'avisame', 'mirá']);

// A string a person never reads (a prompt, an answer to an agent), or a
// word quoted as what not to write, is marked with this comment on the line
// before it, or on its own line: `// tone: keep` in TypeScript, `# tone: keep`
// in a shell script, `<!-- tone: keep -->` in a page.
const KEEP = /(\/\/|#|<!--)\s*tone: keep\b/;

// Also at the start of a label: «Repos» (#959). Not «App» nor «Docs»,
// which are names too (GitHub App, Google Docs).
const ABBREVIATIONS = /^(repo|repos|app|apps|admin|admins|config|configs|docs|info|PR|PRs|Repo|Repos|Config|Configs|Info)$/;

// A string that reads as Spanish prose.
// «no» and «a» are English too: not enough by themselves.
const SPANISH =
  /(^|\s)(el|la|los|las|de|del|que|en|un|una|se|con|por|para|lo|es|y|o|al|tu|te|hay|sin|ya|si|pero|como|cuando|está|son|más|su|sus|le|les)(\s|[.,:;!?]|$)/i;

function isVoseo(word: string, file: string): boolean {
  const w = word.toLowerCase();
  if (VOSEO_EXTRA.has(w)) return true;
  if (VOSEO_WITH_PRONOUN.test(w)) return true;
  if (NOT_VOSEO.has(w) || FIRST_PERSON.has(w)) return false;
  if (!/(ás|és|ís|á|é|í)$/.test(w) || w.length < 3) return false;
  if (FIRST_PERSON_TOO.test(w) && !NO_FIRST_PERSON.test(file)) return false;
  return true;
}

// Prose without what isn't prose: code, interpolations, URLs, paths, file
// names, flags and variables.
function prose(text: string): string {
  return text
    .replace(/`[^`]*`/g, ' ')
    .replace(/\$\{[^}]*\}/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\]\([^)]*\)/g, '] ')
    .replace(/<[^>\n]*>|&lt;[^&\n]*&gt;/g, ' ')
    .replace(/\S*[/\\]\S*/g, ' ')
    .replace(/\S+\.(json|ts|tsx|md|mdx|yml|yaml|sh|env|js)\b/g, ' ')
    .replace(/(^|\s)-{1,2}[\w-]+/g, ' ')
    .replace(/\b[A-Z][A-Z0-9_]{2,}\b/g, ' ');
}

function wordsOf(text: string, file: string, line: number, pullRequestCounts: boolean): Finding[] {
  const found: Finding[] = [];
  const clean = prose(text);
  for (const match of clean.matchAll(/(?<![\p{L}\p{N}_.@#:-])(\p{L}+)(?![\p{L}\p{N}_]|\.\p{L}|-\p{L})/gu)) {
    const word = match[1];
    const at = line + clean.slice(0, match.index).split('\n').length - 1;
    if (isVoseo(word, file)) found.push({ file, line: at, kind: 'voseo', word });
    else if (/^slices?$/i.test(word)) found.push({ file, line: at, kind: 'slice', word });
    else if (ABBREVIATIONS.test(word)) found.push({ file, line: at, kind: 'abreviatura', word });
  }
  if (pullRequestCounts)
    for (const match of clean.matchAll(/pull requests?/gi))
      found.push({ file, line: line + clean.slice(0, match.index).split('\n').length - 1, kind: 'pull request', word: match[0] });
  return found;
}

// A JSX element's classes: `className="app menu"`, also in a template or a condition.
function inClassName(node: ts.Node): boolean {
  for (let at: ts.Node | undefined = node.parent; at && !ts.isJsxElement(at) && !ts.isSourceFile(at); at = at.parent)
    if (ts.isJsxAttribute(at)) return at.name.getText() === 'className';
  return false;
}

// The text of the strings, the templates and the JSX of a TypeScript file.
function scanCode(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  // In the dashboard and the portal, a pull request is the integration's word (#611).
  const ui = /^src\/apps\/(dashboard|portal)\//.test(file);
  const found: Finding[] = [];
  const lines = text.split('\n');
  const check = (node: ts.Node, value: string) => {
    // In the dashboard and the portal, every string with a space is for a
    // person, also a short label without a common word («Presentar PR»);
    // a class name isn't. Their JSX text is always for a person, also a
    // single word (a column's «PRs», #959): a string without a space may be
    // a key, the text between tags never is.
    const shown = ui && ts.isJsxText(node);
    if ((!shown && !/\s/.test(value.trim())) || (!ui && !SPANISH.test(value)) || inClassName(node)) return;
    // Written for an agent, not a person, and marked so by hand.
    const at = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
    if (KEEP.test(lines[at - 1] ?? '') || KEEP.test(lines[at] ?? '')) return;
    found.push(...wordsOf(value, file, source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, ui));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isLiteralTypeNode(node)) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) check(node, node.text);
    else if (ts.isTemplateExpression(node)) check(node, [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' ${x} '));
    else if (ts.isJsxText(node)) check(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// A page of the site, or AGENTS.md: its prose, without the frontmatter's
// keys, the code blocks or the imports.
function scanPage(file: string, text: string): Finding[] {
  const found: Finding[] = [];
  const lines = text.split('\n');
  let fenced = false;
  for (const [i, raw] of lines.entries()) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || /^(import|export) /.test(raw) || /^---\s*$/.test(raw)) continue;
    if (KEEP.test(raw) || KEEP.test(lines[i - 1] ?? '')) continue;
    const line = raw.replace(/^(title|description|label):\s*/, '');
    found.push(...wordsOf(line, file, i + 1, false));
  }
  return found;
}

// What a shell script prints: its quoted strings and its heredocs, not its
// comments. A string counts as in the code: when it reads as Spanish prose.
function scanShell(file: string, text: string): Finding[] {
  const found: Finding[] = [];
  const lines = text.split('\n');
  let heredoc: string | null = null;
  for (const [i, raw] of lines.entries()) {
    const kept = KEEP.test(lines[i - 1] ?? '');
    if (heredoc !== null) {
      if (raw.trim() === heredoc) heredoc = null;
      else if (!kept && /\s/.test(raw.trim()) && SPANISH.test(raw)) found.push(...wordsOf(raw, file, i + 1, false));
      continue;
    }
    if (/^\s*#/.test(raw)) continue;
    const opens = raw.match(/<<-?\s*['"]?(\w+)['"]?/);
    if (opens && !raw.includes('<<<')) heredoc = opens[1];
    if (kept) continue;
    for (const match of raw.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)) {
      const value = (match[1] ?? match[2]).replace(/\$\{?\w+\}?|\$\([^)]*\)/g, ' ');
      if (/\s/.test(value.trim()) && SPANISH.test(value)) found.push(...wordsOf(value, file, i + 1, false));
    }
  }
  return found;
}

// What's checked: the code of src/ that isn't a test or a prompt, the
// scripts of scripts/, AGENTS.md and the site's pages.
export function toneFiles(root: string): string[] {
  const listed = execFileSync('git', ['ls-files', '--', 'src', 'scripts', 'AGENTS.md', 'docs/site/src/content/docs'], { cwd: root, encoding: 'utf8' }).split(
    '\n',
  );
  return listed.filter(
    (f) =>
      f === 'AGENTS.md' ||
      /^scripts\/[^/]+\.(ts|sh)$/.test(f) ||
      (/^src\/.*\.(ts|tsx)$/.test(f) &&
        !/\.(test|spec)\.tsx?$/.test(f) &&
        !/(^|\/)prompts\.ts$/.test(f) &&
        // What the agents can do, described for them (ronin-act).
        f !== 'src/platform/actions/catalog.ts' &&
        !/\/testing\//.test(f) &&
        !/\.d\.ts$/.test(f)) ||
      /^docs\/site\/src\/content\/docs\/.*\.mdx?$/.test(f),
  );
}

export function scanFile(root: string, file: string): Finding[] {
  const text = readFileSync(`${root}/${file}`, 'utf8');
  if (/\.mdx?$/.test(file)) return scanPage(file, text);
  return file.endsWith('.sh') ? scanShell(file, text) : scanCode(file, text);
}

export function scanTone(root: string): Finding[] {
  return toneFiles(root).flatMap((file) => scanFile(root, file));
}

// How many of each file, as the baseline keeps them.
export function countsOf(findings: Finding[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.file] = (counts[f.file] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

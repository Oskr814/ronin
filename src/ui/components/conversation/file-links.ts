// A file of the pull request that ronin names in an answer, between
// backticks («`src/cart.ts`», «`cart.ts:12`»), as a link to it in Archivos
// (#1344). Only the pull request's: another path stays as text, and so does
// a name that several of them end in.

// Its line, if it says one: «:12», «:12-20».
const PLACE = /^(.+?)(?::(\d+)(?:[-–]\d+)?)?$/;
// Code in a block and what's already a link stay as they are; the code of a line is group 1.
const CODE = /```[\s\S]*?(?:```|$)|\[[^\]\n]*\]\([^)\n]*\)|`([^`\n]+)`/g;

// In the dashboard, the link is this, and its page opens the file.
export const FILE_HASH = '#file=';

export interface FilePlace {
  path: string;
  line?: number;
}

export function linkFiles(text: string, files: string[]): string {
  if (!files.length) return text;

  return text.replace(CODE, (all: string, code?: string) => {
    const [, name, line] = (code && PLACE.exec(code)) || [];
    const path = name && fileNamed(name, files);

    return path ? `[${all}](${fileHref({ path, ...(line ? { line: Number(line) } : {}) })})` : all;
  });
}

function fileNamed(name: string, files: string[]): string | null {
  if (files.includes(name)) return name;

  const ending = files.filter((f) => f.endsWith(`/${name}`));

  return ending.length === 1 ? ending[0]! : null;
}

// Parentheses would end the Markdown link.
const encoded = (path: string) => encodeURIComponent(path).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'));

const fileHref = ({ path, line }: FilePlace) => `${FILE_HASH}${encoded(path)}${line ? `:${line}` : ''}`;

// Where a link of those goes; null if it isn't one.
export function fileOfHref(href: string): FilePlace | null {
  const [, path, line] = /^#file=([^:]+)(?::(\d+))?$/.exec(href) ?? [];

  return path ? { path: decodeURIComponent(path), ...(line ? { line: Number(line) } : {}) } : null;
}

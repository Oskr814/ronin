// What a live Codex may run (live.ts, #921). Codex has no Read tool: it
// reads through `exec_command`, so a read often comes as a compound command
// (`cat a; rg x b | head`). `commandActions` may say each part only reads;
// when it doesn't, ronin decides here: a command made only of known
// read-only commands and safe separators is accepted, and anything that can
// write, substitute or run something else is declined. Anything not in the
// list is declined: the list grows when a read needs it, not the other way.

// Commands that only read, for reading code: the ones with an option that
// writes, follows forever or runs another command are checked in unsafe().
// Nothing that shows the environment or other processes (printenv, ps).
const READ_COMMANDS = new Set([
  'basename',
  'cat',
  'cut',
  'diff',
  'dirname',
  'du',
  'echo',
  'file',
  'find',
  'grep',
  'head',
  'ls',
  'nl',
  'printf',
  'pwd',
  'readlink',
  'realpath',
  'rg',
  'sort',
  'stat',
  'tail',
  'tr',
  'tree',
  'true',
  'uniq',
  'wc',
  'which',
]);

// The separators a compound read may use: `;`, a newline, a pipe, `&&`, `||`.
const SEPARATORS = new Set([';', '|', '&', '\n']);

// A command line as words, split by the separators outside quotes. Null for
// what can write or run something else: a redirection, a substitution, an
// expansion, or a quote left open.
function shellWords(command: string): string[][] | null {
  const parts: string[][] = [[]];
  let word = '';
  let started = false;
  let quote: "'" | '"' | null = null;

  const pushWord = () => {
    if (!started) return;
    parts[parts.length - 1]!.push(word);
    word = '';
    started = false;
  };

  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
      started = true;
      continue;
    }
    if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\') {
        const next = command[++i];
        if (next === undefined) return null;
        word += next;
        started = true;
      } else if (c === '$' || c === '`') return null;
      else word += c;
      started = true;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      started = true;
      continue;
    }
    if (c === '\\') {
      const next = command[++i];
      if (next === undefined) return null;
      word += next;
      started = true;
      continue;
    }
    if (c === '$' || c === '`' || c === '(' || c === ')' || c === '<' || c === '>') return null;
    if (SEPARATORS.has(c)) {
      pushWord();
      if (c !== '\n' || parts[parts.length - 1]!.length) parts.push([]);
      continue;
    }
    if (/\s/.test(c)) {
      pushWord();
      continue;
    }
    word += c;
    started = true;
  }
  if (quote) return null;
  pushWord();

  return parts.filter((p) => p.length);
}

// A short option, alone or among others (`-ro`), or a long one, with or
// without its value (`--output=x`).
const shortOpt = (arg: string, letters: string) => new RegExp(`^-[^-]*[${letters}]`).test(arg);
const longOpt = (arg: string, ...names: string[]) => names.some((n) => arg === `--${n}` || arg.startsWith(`--${n}=`));

// Whether a read command, with these arguments, writes a file, follows a
// file forever or runs another command.
function unsafe(command: string, args: string[]): boolean {
  switch (command) {
    case 'find':
      return args.some((a) => /^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/.test(a));
    case 'rg':
      return args.some((a) => longOpt(a, 'pre', 'hostname-bin'));
    case 'sort':
      return args.some((a) => shortOpt(a, 'o') || longOpt(a, 'output', 'compress-program'));
    case 'tail':
      return args.some((a) => shortOpt(a, 'fF') || longOpt(a, 'follow', 'retry'));
    case 'tree':
      return args.some((a) => shortOpt(a, 'o') || longOpt(a, 'output'));
    case 'diff':
      return args.some((a) => longOpt(a, 'output'));
    case 'file':
      return args.some((a) => shortOpt(a, 'C') || longOpt(a, 'compile'));
    // `uniq in out` writes its second file.
    case 'uniq':
      return args.filter((a) => !a.startsWith('-')).length > 1;
    default:
      return false;
  }
}

// Whether a simple command is a read: a known command, with none of the
// options that write a file or run another command.
function reads(words: string[]): boolean {
  const command = words[0]!;
  if (!READ_COMMANDS.has(command)) return false;
  // `NAME=value command` would change what the next command resolves to.
  if (words.some((w, i) => i > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w))) return false;

  return !unsafe(command, words.slice(1));
}

// A command made only of reads: `cat a; rg x b | head`.
// No `$(…)`, no backticks, no `$VAR`, no redirection, no grouping.
export function readOnlyCommand(command: string): boolean {
  const parts = shellWords(command);
  if (!parts?.length) return false;

  return parts.every(reads);
}

// A command as codex runs it, without its shell wrapper (`bash -lc '…'`):
// the script, unquoted as the shell would. A wrapper whose script isn't one
// shell word (`bash -lc 'cat a'; rm x`) stays as it is, and is declined.
export function innerCommand(command: string): string {
  const wrapped = /^(?:\/\S*\/)?(?:ba|z)?sh\s+-l?c\s+([\s\S]+)$/.exec(command.trim());
  const script = wrapped ? shellWords(wrapped[1]!) : null;
  const only = script?.length === 1 && script[0]!.length === 1 ? script[0]![0]! : null;

  return (only ?? command).trim();
}

// Whether a command is one of `allowed`, alone: no other command chained,
// piped or substituted into it. Read as the shell reads it, so a quoted
// argument may carry newlines, pipes or `>` (the body of an issue in
// `--json '…'`), and only what's outside the quotes counts.
export function allowedCommand(command: string, allowed: string[]): boolean {
  const inner = innerCommand(command);
  const parts = shellWords(inner);
  // One command, and not left in the background or ended by a separator
  // (`ronin-act x &`): shellWords drops the empty part after it.
  if (parts?.length !== 1 || /[;&|]\s*$/.test(inner)) return false;

  const words = parts[0]!;

  return allowed.some((c) => {
    const name = c.split(' ');

    return name.every((w, i) => words[i] === w);
  });
}

// What codex asks to run, answered: its parsed actions are all reads and
// searches, it's an allowed command, or it's made only of reads.
export function commandDecision(params: any, allowed: string[]): 'accept' | 'decline' {
  const actions: any[] = params?.commandActions ?? [];
  if (actions.length && actions.every((a) => ['read', 'listFiles', 'search'].includes(a?.type))) return 'accept';
  if (typeof params?.command !== 'string') return 'decline';
  if (allowedCommand(params.command, allowed)) return 'accept';
  if (readOnlyCommand(innerCommand(params.command))) return 'accept';

  return 'decline';
}

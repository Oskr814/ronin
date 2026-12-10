// What a live Codex may run (live.ts, #921). Codex has no Read tool: it
// reads through `exec_command`, so a read often comes as a compound command
// (`cat a; rg x b | head`). `commandActions` may say each part only reads;
// when it doesn't, ronin decides here: a command made only of known
// read-only commands and safe separators is accepted, and anything that can
// write, substitute or run something else is declined. Anything not in the
// list is declined: the list grows when a read needs it, not the other way.

// Commands that only read, with no option that writes or runs another
// command (the ones that have one are checked in unsafeArg).
const READ_COMMANDS = new Set([
  'basename',
  'cat',
  'cksum',
  'column',
  'comm',
  'cut',
  'date',
  'df',
  'diff',
  'dirname',
  'du',
  'echo',
  'file',
  'find',
  'fold',
  'grep',
  'head',
  'id',
  'join',
  'jq',
  'ls',
  'md5sum',
  'nl',
  'od',
  'paste',
  'pgrep',
  'printf',
  'printenv',
  'ps',
  'pwd',
  'readlink',
  'realpath',
  'rev',
  'rg',
  'sha1sum',
  'sha256sum',
  'sha512sum',
  'sort',
  'stat',
  'strings',
  'tac',
  'tail',
  'tr',
  'tree',
  'true',
  'uname',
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

// Options of a read command that write a file or run another command.
function unsafeArg(command: string, arg: string): boolean {
  if (command === 'find') return /^-(?:exec|execdir|ok|okdir|delete|fprint|fprintf|fls)$/.test(arg);
  if (command === 'rg') return arg === '--pre' || arg.startsWith('--pre=') || arg === '--hostname-bin' || arg.startsWith('--hostname-bin=');
  if (command === 'sort') return /^-o/.test(arg) || arg === '--compress-program' || arg.startsWith('--compress-program=');
  if (command === 'diff') return /^-o/.test(arg) || arg === '--output' || arg.startsWith('--output=');
  if (command === 'tree') return /^-o/.test(arg) || arg === '--output' || arg.startsWith('--output=');
  if (command === 'file') return /^-[^-]*C/.test(arg) || arg === '--compile';
  if (command === 'date') return /^-s/.test(arg) || arg === '--set' || arg.startsWith('--set=');

  return false;
}

// Whether a simple command is a read: a known command, with none of the
// options that write a file or run another command.
function reads(words: string[]): boolean {
  const command = words[0]!;
  if (!READ_COMMANDS.has(command)) return false;
  // `NAME=value command` would change what the next command resolves to.
  if (words.some((w, i) => i > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w))) return false;

  return !words.slice(1).some((arg) => unsafeArg(command, arg));
}

// A command made only of reads: `cat a; rg x b | head`.
// No `$(…)`, no backticks, no `$VAR`, no redirection, no grouping.
export function readOnlyCommand(command: string): boolean {
  const parts = shellWords(command);
  if (!parts?.length) return false;

  return parts.every(reads);
}

// A command as codex runs it, without its shell wrapper (`bash -lc '…'`).
export function innerCommand(command: string): string {
  const wrapped = /^(?:\/\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/.exec(command.trim());

  return (wrapped ? wrapped[2]! : command).trim();
}

// Whether a command is one of `allowed`, alone: no other command chained,
// piped or substituted into it.
export function allowedCommand(command: string, allowed: string[]): boolean {
  const inner = innerCommand(command);
  if (/[;&|`\n<>]|\$\(/.test(inner)) return false;

  return allowed.some((c) => inner === c || inner.startsWith(`${c} `));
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

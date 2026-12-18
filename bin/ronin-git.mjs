// What a session of the chat may run of git in its folder (#959): only what
// reads. A subcommand of the list, with none of the options that write a
// file, run another command or read outside the repository; anything else is
// refused before git runs. `ronin-git` runs it; this file says what passes.
//
//   ronin-git log --oneline -5
//   ronin-git show HEAD~1 -- src/cart.ts
//   ronin-git blame -L 10,20 src/cart.ts

// The subcommands that only read.
const READS = new Set(['log', 'show', 'diff', 'blame', 'status', 'ls-files', 'ls-tree', 'grep', 'shortlog', 'rev-parse', 'describe', 'merge-base', 'cat-file']);

// Long options that write a file, run another command or leave the repository.
const UNSAFE_LONG = ['output', 'output-directory', 'ext-diff', 'no-index', 'open-files-in-pager', 'exec', 'upload-pack', 'git-dir', 'work-tree'];

// git takes a long option by any prefix that names only it (`--outp=x` is
// `--output=x`): any prefix of an unsafe one is refused too.
const longOpt = (arg, name) => {
  const given = arg.slice(2).split('=')[0];

  return given.length >= 2 && name.startsWith(given);
};

// Why it can't run, or null when it can.
export function refusal(argv) {
  const [command, ...args] = argv;
  if (!command) return 'falta el subcomando: ronin-git log, show, diff, blame…';
  if (!READS.has(command)) return `ronin-git solo lee: ${command} no está entre ${[...READS].join(', ')}`;

  for (const arg of args) {
    // From here on, paths.
    if (arg === '--') break;
    if (!arg.startsWith('-')) continue;
    const unsafe = arg.startsWith('--') && UNSAFE_LONG.find((name) => longOpt(arg, name));
    if (unsafe) return `ronin-git no deja usar --${unsafe}: escribe un archivo o sale del repositorio`;
    // `grep -O` opens the files with another program.
    if (command === 'grep' && /^-[^-]*O/.test(arg)) return 'ronin-git no deja usar -O: abre los archivos con otro programa';
  }

  return null;
}

// What git is run with: no pager, no lock taken on the index, no fsmonitor hook.
export const gitArgs = (argv) => ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', ...argv];

// And git itself refuses an abbreviated option, where it parses them.
export const GIT_ENV = { GIT_PAGER: 'cat', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_TEST_DISALLOW_ABBREVIATED_OPTIONS: '1' };

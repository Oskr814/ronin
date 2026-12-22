import { host } from '../host/host.js';

// Commits and PR titles ronin writes itself (exploration memory, its PR)
// follow the product repo's own convention, read off its base branch — a
// squash-merged PR title lands on main as a commit like any other. Agents
// get the same rule in their prompts (prompts.ts's COMMIT_STYLE_RULE).

export type CommitStyle = 'conventional' | 'plain';
export type CommitLanguage = 'en' | 'es';

export interface CommitConvention {
  style: CommitStyle;
  language: CommitLanguage;
  // Recent subjects, newest first — examples for whoever writes the next one.
  examples: string[];
}

const CONVENTIONAL_RE = /^[a-z]+(\([^)]+\))?!?: \S/;
const HISTORY_SIZE = 30;

// Conventional when most of the recent subjects are. Merge commits say
// nothing about the team's style, and a repo with too little history is
// left as plain.
export function styleOf(subjects: string[]): CommitStyle {
  const relevant = subjects.filter((s) => s.trim() && !/^Merge (pull request|branch|remote-tracking)/.test(s));
  if (relevant.length < 5) return 'plain';
  const conventional = relevant.filter((s) => CONVENTIONAL_RE.test(s)).length;
  return conventional * 2 >= relevant.length ? 'conventional' : 'plain';
}

const SPANISH_RE = /[áéíóúñ¿¡]|\b(de|del|la|las|los|el|para|con|que|por|una|al|cuando|sin|desde|agregar|corregir|quitar)\b/i;
const ENGLISH_RE = /\b(the|to|and|of|for|with|from|on|add|fix|use|remove|stop|make|drop|when|instead|into)\b/i;

// The language most subjects are written in, ignoring what precedes the
// first ": " (type and scope are English either way). Ties go to English.
export function languageOf(subjects: string[]): CommitLanguage {
  let es = 0;
  let en = 0;
  for (const subject of subjects) {
    const text = subject.replace(/^[^:]*:\s*/, '');
    if (SPANISH_RE.test(text)) es++;
    else if (ENGLISH_RE.test(text)) en++;
  }
  return es > en ? 'es' : 'en';
}

export async function repoCommitConvention(dir: string, ref: string): Promise<CommitConvention> {
  const { stdout } = await host()
    .exec('git', ['log', '--format=%s', `-${HISTORY_SIZE}`, ref], { cwd: dir })
    .catch(() => ({ stdout: '' }));
  const subjects = stdout.split('\n').filter((s) => s.trim());
  return { style: styleOf(subjects), language: languageOf(subjects), examples: subjects.slice(0, 15) };
}

// What a supervisor commit changed, for writing its subject: a description
// of the change for the writer (any language), and a ready subject text per
// language for when no writer answers.
export interface CommitChange {
  description: string;
  fallback: Record<CommitLanguage, string>;
}

const MAX_SUBJECT = 100;

// Whether a subject someone wrote for us is usable: one line, the expected
// prefix, short, with something after the prefix.
export function acceptSubject(raw: string, prefix: string): string | undefined {
  const line =
    raw
      .trim()
      .replace(/^["'`]+|["'`]+$/g, '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .pop() ?? '';
  if (!line.startsWith(prefix) || line.length > MAX_SUBJECT || line.length <= prefix.length + 3) return undefined;
  return line;
}

// The subjects of a branch's last commits, for an agent that writes the
// subject of a commit ronin makes (a change asked in the chat or of the PR's
// companion): it can't run `git log`. ronin's own of those are left out, so a
// subject that came out wrong isn't copied; past the branch's own, the log
// goes on into its base. `origin/<branch>` when the clone has it. Those
// bodies are the ones ronin wrote before its commits stopped saying so.
const OWN_BODIES = ['desde el chat de ronin', 'desde el tablero de ronin'];
const BRANCH_EXAMPLES = 10;

export async function branchSubjects(dir: string, branch: string): Promise<string[]> {
  const log = (ref: string) =>
    host().exec('git', ['log', '--format=%s', '--no-merges', '--invert-grep', ...OWN_BODIES.map((b) => `--grep=${b}`), `-${BRANCH_EXAMPLES}`, ref, '--'], {
      cwd: dir,
    });
  const { stdout } = await log(`origin/${branch}`)
    .catch(() => log('HEAD'))
    .catch(() => ({ stdout: '' }));

  return stdout.split('\n').filter((s) => s.trim());
}

// How the agent writes that subject: like the branch's.
export function subjectRule(subjects: string[]): string {
  if (!subjects.length) return 'El asunto, en una frase corta.';

  return [
    'El asunto se escribe como los commits de la rama: el mismo formato (el prefijo, como `feat:` o `fix(scope):`, y la clave del ticket si la llevan), el mismo idioma y las mismas mayúsculas. Los últimos:',
    ...subjects.map((s) => `- ${s}`),
  ].join('\n');
}

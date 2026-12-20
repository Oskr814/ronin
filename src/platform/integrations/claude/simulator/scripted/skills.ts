import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { act, git, gitOk } from './commands.js';
import type { Emitter } from './emit.js';
import { fill, issueOf, type ScriptVars, type SkillScript } from './script.js';

// What the scripted claude does in a run of each skill, the way the skill
// asks a real agent to do it (plugin/skills/<skill>/SKILL.md): the same
// files, commits and actions of ronin, with the texts of the demo's script.

// What it reads in ronin's prompts. test/bin/scripted-claude-prompts.test.ts
// builds the real prompts and checks each of these still finds its part.
export const PROMPT = {
  skill: /Usa la skill ronin:([\w-]+)/,
  // The branch: of a run on a branch, or of a PR's checkout in detached HEAD.
  branch: /rama (?:es )?"([^"]+)"/,
  // The PR's branch, in resolve-conflicts.
  merging: /que mergea "([^"]+)"/,
  asksStatus: /pide estado/,
  // A review thread to answer, by its first comment's id (fix-findings).
  thread: /Hilo con primer comentario (\d+):/g,
  // A request from the dashboard, by its id (fix-findings).
  asked: /\(id (\d+), kind "command"/g,
  reviewOutput: /Tu salida: (.+?), con esta forma/,
  resolutionOutput: /Tu salida, el JSON de la skill: (.+)/,
  trailer: /"(Ronin-Run: [^"]+)"/,
};

export function skillOf(prompt: string): string | null {
  return PROMPT.skill.exec(prompt)?.[1] ?? null;
}

export interface Run {
  cwd: string;
  prompt: string;
  script: SkillScript;
  emit: Emitter;
}

interface Texts {
  title: string;
  body: string;
  summary: string;
  reply: string;
  files: Record<string, string> | undefined;
  branch: string;
}

type Skill = (run: Run, texts: Texts) => Promise<string>;

export const SKILLS: Record<string, Skill> = {
  'plan-slices': async ({ cwd, emit }, t) => {
    await act(cwd, 'work.propose', { files: Object.keys(t.files ?? {}), approach: t.summary });
    emit.step('Dejé la propuesta técnica.');

    await act(cwd, 'tasks.set', { slices: [t.title] });
    emit.step(`Dejé la parte: ${t.title}`);

    await act(cwd, 'result.report', { summary: t.summary });

    return t.summary;
  },

  implement: async (run, t) => {
    const { cwd, prompt, emit } = run;

    writeFiles(run, t.files ?? { [defaultFile(t.branch)]: `# ${t.title}\n\n${t.body}\n` });
    await commit(run, t.title, false);
    emit.step('Hice el commit del cambio.');

    await act(cwd, 'git.push', {});
    emit.step(`Subí la rama ${t.branch}.`);

    await act(cwd, 'pr.create', { title: t.title, body: t.body });
    emit.step(`Abrí el pull request: ${t.title}`);

    const status = PROMPT.asksStatus.test(prompt) ? { status: 'done' } : {};
    await act(cwd, 'result.report', { summary: t.summary, ...status });

    return t.summary;
  },

  'fix-findings': async (run, t) => {
    const { cwd, prompt, emit } = run;
    const threads = [...prompt.matchAll(PROMPT.thread)].map((m) => Number(m[1]));
    // Only the requests from the dashboard: pr.reply answers them there.
    const asked = [...prompt.matchAll(PROMPT.asked)].map((m) => Number(m[1]));

    for (const commentId of threads) {
      await act(cwd, 'pr.reply', { commentId, body: t.reply });
      emit.step(`Respondí el hilo ${commentId}.`);
    }

    if (t.files) writeFiles(run, t.files);
    else appendFileSync(join(cwd, mkdirFor(cwd, defaultFile(t.branch))), `\n- ${t.summary}\n`);
    await commit(run, '', true);
    emit.step('Hice el amend del commit.');

    await act(cwd, 'git.push', {});
    emit.step(`Subí la rama ${t.branch}.`);

    for (const commentId of asked) await act(cwd, 'pr.reply', { commentId, body: t.reply });

    await act(cwd, 'result.report', { summary: t.summary, threads: threads.map((commentId) => ({ commentId, changed: true, reply: t.reply })) });

    return t.summary;
  },

  'review-pr': async ({ prompt, emit }, t) => {
    const output = PROMPT.reviewOutput.exec(prompt)?.[1];
    if (!output) throw new Error('el prompt no dice dónde va la salida');

    writeJson(output, { findings: [], resolveThreads: [], mentionReplies: [] });
    emit.step('Revisé el pull request: no encontré problemas.');

    return t.summary;
  },

  'resolve-conflicts': async (run, t) => {
    const { cwd, prompt, emit } = run;
    const output = PROMPT.resolutionOutput.exec(prompt)?.[1]?.trim();
    if (!output) throw new Error('el prompt no dice dónde va la salida');

    const files = await finishRebase(run);
    emit.step(`Terminé el rebase con el lado de la rama en ${files.length} archivos.`);

    const done = !(await rebaseInProgress(cwd));
    writeJson(output, {
      resuelto: done,
      archivos: files.map((f) => `\`${f}\`: quedó el lado de la rama.`),
      revisar: [],
      verificacion: t.summary,
      ...(done ? {} : { error: 'el rebase no terminó' }),
    });

    return t.summary;
  },

  'fix-ci': async ({ cwd }, t) => {
    await act(cwd, 'result.report', { summary: t.summary });

    return t.summary;
  },
};

// The texts of a skill's script for this run: its branch and its issue in place.
export async function textsFor(run: Run): Promise<Texts> {
  const branch = await branchOf(run);
  const vars: ScriptVars = { branch, issue: issueOf(branch) };
  const files = run.script.files && Object.fromEntries(Object.entries(run.script.files).map(([path, text]) => [fill(path, vars), fill(text, vars)]));
  const text = (value: string | undefined, fallback: string) => fill(value ?? fallback, vars);

  return {
    title: text(run.script.title, 'Cambio de la demo'),
    body: text(run.script.body, 'Un cambio de la demo.'),
    summary: text(run.script.summary, 'Listo.'),
    reply: text(run.script.reply, 'Listo.'),
    files,
    branch,
  };
}

// The branch as the prompt names it (a detached HEAD has none), or git's.
export const namedBranch = (prompt: string): string | null => (PROMPT.branch.exec(prompt) ?? PROMPT.merging.exec(prompt))?.[1] ?? null;

async function branchOf({ cwd, prompt }: Run): Promise<string> {
  const named = namedBranch(prompt);
  if (named) return named;

  const head = await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => 'HEAD');

  return head === 'HEAD' ? 'demo' : head;
}

const defaultFile = (branch: string) => `demo/${branch.replaceAll('/', '-')}.md`;

function mkdirFor(cwd: string, path: string): string {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });

  return path;
}

function writeFiles({ cwd, emit }: Run, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) writeFileSync(join(cwd, mkdirFor(cwd, path)), text);

  emit.step(`Escribí ${Object.keys(files).join(', ')}.`);
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

// git with an author when the checkout has none: a commit needs one.
async function gitAs(cwd: string, args: string[]): Promise<string> {
  const known = await gitOk(cwd, ['config', 'user.email']);

  return git(cwd, [...(known ? [] : ['-c', 'user.name=ronin', '-c', 'user.email=ronin@example.com']), ...args]);
}

// The commit of everything in the checkout, with the run's trailer when the prompt asks for one.
async function commit({ cwd, prompt }: Run, message: string, amend: boolean): Promise<void> {
  const trailer = PROMPT.trailer.exec(prompt)?.[1];
  await git(cwd, ['add', '-A']);
  await gitAs(cwd, ['commit', '-q', ...(amend ? ['--amend', '--no-edit'] : ['-m', message]), ...(trailer ? ['--trailer', trailer] : [])]);
}

async function rebaseInProgress(cwd: string): Promise<boolean> {
  for (const state of ['rebase-merge', 'rebase-apply']) {
    if (existsSync(resolve(cwd, await git(cwd, ['rev-parse', '--git-path', state])))) return true;
  }

  return false;
}

// Every stop of the rebase, taking the branch's side (in a rebase, "theirs"
// is the commit being replayed), to its end. The files it resolved.
async function finishRebase(run: Run): Promise<string[]> {
  const { cwd } = run;
  const resolved = new Set<string>();

  for (let stop = 0; stop < 100 && (await rebaseInProgress(cwd)); stop++) {
    const conflicted = (await git(cwd, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);

    for (const file of conflicted) {
      if (!(await gitOk(cwd, ['checkout', '--theirs', '--', file]))) await git(cwd, ['rm', '-q', '--', file]);
      resolved.add(file);
    }

    await git(cwd, ['add', '-A']);
    if (
      await gitAs(cwd, ['-c', 'core.editor=true', 'rebase', '--continue']).then(
        () => true,
        () => false,
      )
    )
      continue;

    // Nothing left of the commit on the branch's side: it goes.
    const left = await git(cwd, ['diff', '--name-only', '--diff-filter=U']);
    if (!left) await git(cwd, ['rebase', '--skip']).catch(() => '');
  }

  return [...resolved];
}

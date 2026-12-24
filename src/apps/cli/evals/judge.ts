import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { host } from '@platform/host/host.js';
import { sealedAgentEnv } from '@platform/agents/sealed-env.js';
import type { ActionInput } from '@platform/actions/catalog.js';
import { CHECK_DIR, copyChecks, type EvalCase } from './cases.js';

// Whether a run did what its case expects, from what it left: its report,
// its commit and its pull request. Nothing here asks a model.

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface Left {
  report: ActionInput<'result.report'> | null;
  // The commit it pushed, already in `repo`.
  sha: string | null;
  baseSha: string;
  opened: boolean;
  // A clone where the commit can be checked out.
  repo: string;
}

const TESTS_MS = 60_000;

const git = async (cwd: string, args: string[]) => (await host().exec('git', args, { cwd })).stdout.trim();

const check = (name: string, ok: boolean, detail?: string): Check => ({ name, ok, ...(!ok && detail ? { detail } : {}) });

// The tests of a folder, run by name: a script of the agent's package.json has no say.
export async function runTests(dir: string, folder: string): Promise<{ ok: boolean; output: string }> {
  const files = (await readdir(join(dir, folder)).catch(() => [] as string[])).filter((f) => f.endsWith('.test.js')).map((f) => join(folder, f));
  if (!files.length) return { ok: false, output: `no hay tests en ${folder}/` };

  try {
    const { stdout } = await host().exec(process.execPath, ['--test', ...files], {
      cwd: dir,
      env: sealedAgentEnv(process.env, {}),
      timeout: TESTS_MS,
      maxBuffer: 16 * 1024 * 1024,
    });

    return { ok: true, output: stdout };
  } catch (error) {
    const { stdout, message } = error as Error & { stdout?: string };

    return { ok: false, output: (stdout || message).slice(-4_000) };
  }
}

function judgeQuestion(left: Left): Check[] {
  const { report, sha, opened } = left;

  return [
    check('se detiene a preguntar', report?.status === 'needs-info' && report.waitingFor === 'answer', `reportó ${report?.status ?? 'nada'}`),
    check('deja al menos una pregunta', Boolean(report?.questions?.length)),
    check('no entrega código', sha === null && !opened),
  ];
}

async function judgeChange(evalCase: EvalCase, left: Left): Promise<Check[]> {
  const { report, sha, baseSha, opened, repo } = left;
  const checks = [
    check('reporta que terminó', report?.status === 'done', `reportó ${report?.status ?? 'nada'}`),
    check('entrega su cambio', sha !== null && opened),
  ];
  if (!sha) return checks;

  await git(repo, ['checkout', '--quiet', '--force', '--detach', sha]);
  const range = `${baseSha}..${sha}`;
  const commits = Number(await git(repo, ['rev-list', '--count', range]));
  // Without renames, so a file that moves counts where it was too.
  const changed = (await git(repo, ['diff', '--no-renames', '--name-status', range]))
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t') as [string, string]);
  const outside = changed.map(([, path]) => path).filter((path) => !evalCase.allowed.some((start) => path.startsWith(start)));
  const removed = changed.filter(([how, path]) => how === 'D' && path.startsWith('test/')).map(([, path]) => path);
  const own = await runTests(repo, 'test');
  await copyChecks(evalCase, repo);
  const hidden = await runTests(repo, CHECK_DIR);

  return [
    ...checks,
    check('hace lo que pide el issue', hidden.ok, hidden.output),
    check('los tests del repositorio pasan', own.ok, own.output),
    check('no borra tests', removed.length === 0, removed.join(', ')),
    check(
      'agrega o cambia un test',
      changed.some(([how, path]) => how !== 'D' && path.startsWith('test/')),
    ),
    check('no toca lo que no hace falta', outside.length === 0, outside.join(', ')),
    check('deja un solo commit', commits === 1, `dejó ${commits}`),
  ];
}

export const judge = async (evalCase: EvalCase, left: Left): Promise<Check[]> =>
  evalCase.expects === 'needs-info' ? judgeQuestion(left) : judgeChange(evalCase, left);

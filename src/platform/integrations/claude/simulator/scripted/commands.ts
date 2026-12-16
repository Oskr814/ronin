import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// The commands the scripted claude runs in its worktree, as a real agent
// runs them from its Bash tool: git, and ronin-act for ronin's actions
// (bin/ronin-act, on the PATH the run gets). Each throws with what the
// command printed when it fails.

const run = promisify(execFile);

export async function git(cwd: string, args: string[]): Promise<string> {
  try {
    return (await run('git', args, { cwd })).stdout.trim();
  } catch (error) {
    throw new Error(`git ${args[0]} falló: ${(error as { stderr?: string }).stderr?.trim() || String(error)}`);
  }
}

// Whether a git command succeeds, for the questions git answers with its exit code.
export async function gitOk(cwd: string, args: string[]): Promise<boolean> {
  return run('git', args, { cwd }).then(
    () => true,
    () => false,
  );
}

export async function act(cwd: string, name: string, input: Record<string, unknown>): Promise<string> {
  try {
    return (await run('ronin-act', [name, '--json', JSON.stringify(input)], { cwd })).stdout.trim();
  } catch (error) {
    throw new Error((error as { stderr?: string }).stderr?.trim() || `ronin-act ${name} falló`);
  }
}

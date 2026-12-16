import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT_RUN_ENV, APP_PROCESS_ENV } from '@platform/workers/process.js';

// What an agent's run leaves running (#1066): a dev server, a watcher, a
// command it sent to the background and never stopped. The agent's own
// process ends with the run, but those don't: they lose their parent and
// stay, in a workshop's user (which outlives the run) or in the runner,
// whose drain would wait for them forever. They carry the run's mark
// (AGENT_RUN_ENV), inherited from the agent's environment.

// The process's environment, as /proc has it; null when it can't be read
// (gone, or not ours to read).
export function envOf(procDir: string, pid: string): string[] | null {
  try {
    return readFileSync(join(procDir, pid, 'environ'), 'utf8').split('\0');
  } catch {
    return null;
  }
}

// The run's mark of a process, if it has one.
export function runMarkOf(env: string[]): string | null {
  const prefix = `${AGENT_RUN_ENV}=`;
  const found = env.find((v) => v.startsWith(prefix));

  return found ? found.slice(prefix.length) : null;
}

// The processes still alive with the run's mark. Not an app's (a preview's
// dev servers carry their own mark): those have their own end.
export function processesOfRun(mark: string, procDir = '/proc'): number[] {
  const found: number[] = [];
  let pids: string[];
  try {
    pids = readdirSync(procDir);
  } catch {
    // No /proc (not Linux): nothing to find.
    return [];
  }
  for (const pid of pids) {
    if (!/^\d+$/.test(pid)) continue;
    const env = envOf(procDir, pid);
    if (!env || env.includes(`${APP_PROCESS_ENV}=1`)) continue;
    if (runMarkOf(env) === mark) found.push(Number(pid));
  }

  return found;
}

// Kills what the run left running, once it's over: what it killed. One
// that's gone meanwhile, or can't be signaled, is left as it is.
export function killRunLeftovers(
  mark: string,
  { procDir = '/proc', kill = (pid: number): void => void process.kill(pid, 'SIGKILL') }: { procDir?: string; kill?: (pid: number) => void } = {},
): number[] {
  const killed: number[] = [];
  for (const pid of processesOfRun(mark, procDir)) {
    try {
      kill(pid);
      killed.push(pid);
    } catch {
      // Gone already, or not ours.
    }
  }

  return killed;
}

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_PROCESS_ENV, markOwner } from '@platform/workers/process.js';
import { envOf, runMarkOf } from '@platform/agents/leftovers.js';

// What the runner waits for before it goes (#325): every process of its
// container besides itself — the jobs it started, the agents and workers
// those started in turn, each in its own session. The API's processes share
// the PID namespace (compose.yml) but not the cgroup, which Docker gives each
// container: that's what tells them apart. Not an app's own processes (a
// preview's dev servers, marked with APP_PROCESS_ENV): they run until the
// preview goes, an hour, and aren't work to finish. They go with the runner,
// and the preview with them. Nor what an agent's run left running once its
// ronin process is gone (#1066): a dev server it never stopped isn't work
// either, and would hold the runner forever.

// One process: its parent and its state, from /proc/<pid>/stat. The name
// (between parentheses) may have spaces and parentheses itself.
function statOf(procDir: string, pid: string): { ppid: number; state: string } | null {
  try {
    const stat = readFileSync(join(procDir, pid, 'stat'), 'utf8');
    const [state, ppid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { ppid: Number(ppid), state };
  } catch {
    return null;
  }
}

// Whether it's work to wait for, by its env: not an app's, nor a run's
// leftover (its mark names a ronin process that's gone). One whose env
// can't be read counts as work: waiting for it is the safe side.
function isWork(procDir: string, pid: string): boolean {
  const env = envOf(procDir, pid);
  if (!env) return true;
  if (env.includes(`${APP_PROCESS_ENV}=1`)) return false;
  const mark = runMarkOf(env);
  if (mark === null) return true;
  const owner = statOf(procDir, String(markOwner(mark)));

  return owner !== null && owner.state !== 'Z';
}

const cgroupOf = (procDir: string, pid: string): string | null => {
  try {
    return readFileSync(join(procDir, pid, 'cgroup'), 'utf8');
  } catch {
    return null;
  }
};

// The pids still alive in this process's cgroup: not itself, not the
// container's init, not a zombie, not a `docker exec` (no parent in the
// namespace) someone has open, not an app's and not a run's leftover.
export function busyProcesses(procDir = '/proc', self = process.pid): number[] {
  const own = cgroupOf(procDir, String(self));
  if (own === null) return [];
  const init = statOf(procDir, String(self))?.ppid;
  const busy: number[] = [];
  for (const pid of readdirSync(procDir)) {
    if (!/^\d+$/.test(pid) || Number(pid) === self || Number(pid) === init) continue;
    const stat = statOf(procDir, pid);
    if (!stat || stat.state === 'Z' || stat.ppid === 0) continue;
    if (cgroupOf(procDir, pid) === own && isWork(procDir, pid)) busy.push(Number(pid));
  }
  return busy;
}

// What a process is, to say what the drain waits for: its command line,
// with the paths of ronin's scripts short and its request cut.
export function processName(procDir: string, pid: number): string {
  try {
    const line = readFileSync(join(procDir, String(pid), 'cmdline'), 'utf8')
      .split('\0')
      .filter(Boolean)
      .join(' ');
    const short = line.replace(/\S*\/(dist|src)\//g, '').replace(/\.(js|ts)\b/g, '');

    return `${pid} ${short.length > MAX_NAME ? `${short.slice(0, MAX_NAME)}…` : short}`;
  } catch {
    return String(pid);
  }
}

const MAX_NAME = 120;

// Resolves once nothing of the container is left running, saying every
// `reportEveryMs` which processes still are. Whatever Docker's grace period
// (stop_grace_period) doesn't leave room for is cut, as before.
export async function drain(
  report: (busy: string[]) => void,
  { pollMs = 5000, reportEveryMs = 60_000, busy = (): string[] => busyProcesses().map((pid) => processName('/proc', pid)) } = {},
): Promise<void> {
  let reported = 0;
  for (let left = busy(); left.length > 0; left = busy()) {
    if (Date.now() - reported >= reportEveryMs) {
      report(left);
      reported = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

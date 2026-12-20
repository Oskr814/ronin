import { readFileSync } from 'node:fs';

// Whether a process is still running: signal 0 checks without sending
// anything. EPERM: alive, just not ours to signal.
export function pidAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const read = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
};

// Who a process is, beyond its pid: the machine's start and the process's,
// from /proc. After a restart another process may have the same pid — a
// container's are low and come again — but never with this mark. Null when
// it's gone, and where there's no /proc.
export function processMark(pid: number): string | null {
  const stat = read(`/proc/${pid}/stat`);
  // After the name, which may carry spaces and parentheses.
  const started = stat?.slice(stat.lastIndexOf(')') + 2).split(' ')[19];

  return started ? `${read('/proc/sys/kernel/random/boot_id') ?? ''}:${started}` : null;
}

// Whether the process kept with that pid and mark is still running. One
// kept without a mark, where there are marks, is from before them (a
// version ago, so a restart ago): gone.
export function sameProcess(pid: number | null, mark: string | null): boolean {
  return pid !== null && pidAlive(pid) && processMark(pid) === mark;
}

// What a process writes in a lock file, and whether who wrote it is still
// there. One with the pid alone, from before the marks, goes by it.
export const signature = (pid = process.pid): string => [pid, processMark(pid)].filter((x) => x !== null).join(' ');
export function signerAlive(text: string): boolean {
  const [pid, mark] = text.trim().split(' ');

  return mark ? sameProcess(Number(pid), mark) : pidAlive(Number(pid));
}

// Set in the env of an app's own processes (a preview's dev servers, a
// prototype's, an exploration's: domains/runtime/app.ts). They aren't
// jobs: the runner's drain doesn't wait for them (apps/api/jobs/drain.ts).
export const APP_PROCESS_ENV = 'RONIN_APP_PROCESS';

// Set in the env of an agent's run (platform/agents/agent-task.ts): the pid
// of ronin's process that runs it and the run's id. Whatever the agent
// starts carries it, so what it leaves running is found when the run is
// over (#1066): the run kills it when it ends (agents/leftovers.ts), and
// the runner's drain doesn't wait for one whose ronin process is gone.
export const AGENT_RUN_ENV = 'RONIN_AGENT_RUN';
export const agentRunMark = (runId: string, pid = process.pid): string => `${pid}:${runId}`;
// The pid of ronin's process the mark names; 0 when it isn't one.
export const markOwner = (mark: string): number => {
  const pid = Number(mark.split(':')[0]);

  return Number.isInteger(pid) && pid > 0 ? pid : 0;
};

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

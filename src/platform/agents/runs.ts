import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { cpus, freemem, loadavg, totalmem } from 'node:os';
import { join } from 'node:path';
import { logsDir, localDay } from '@platform/agents/run-files.js';
import { config } from '@platform/config/config.js';
import { getDb, type Db } from '@platform/db/db.js';
import { overBudget, tickMetricsOf, type SlowTicks } from '@platform/timing-report.js';
import { pidAlive } from '@platform/workers/process.js';
import { lastRunDb, listRunsDb, putRun, thisHost, workRunsGoing, type IndexedRun, type RunningOf, type RunOf } from '@platform/agents/runs-store.js';
import { stepText, type RunLine, type RunOutcome, type RunSummary } from '@platform/agents/run-record.js';

// What the dashboard reads from this runner's own files (#65): the per-run
// records (logs/runs/), each account's usage (logs/usage/), the agent slots
// and what waits for one (.ronin-slots/), and the tick log's metrics. All of
// it local: what needs GitHub (titles, slices, labels) comes later.

export type { RunLine, RunState, RunSummary } from '@platform/agents/run-record.js';

// How far back the dashboard looks for an item's runs.
export const HISTORY_DAYS = 14;

export const RUN_ID_PATTERN = /^(\d{4})(\d{2})(\d{2})T\d{6}-[a-z0-9-]+$/;

export function runPath(runId: string): string | null {
  const match = RUN_ID_PATTERN.exec(runId);
  if (!match) return null;
  return join(logsDir(), 'runs', `${match[1]}-${match[2]}-${match[3]}`, `${runId}.jsonl`);
}

export function readRunLines(path: string): RunLine[] {
  const lines: RunLine[] = [];
  for (const raw of readFileSync(path, 'utf8').split('\n')) {
    if (!raw.trim()) continue;
    try {
      lines.push(JSON.parse(raw) as RunLine);
    } catch {
      // A line half written right now: the next read has it whole.
    }
  }
  return lines;
}

export function summarizeRun(lines: RunLine[]): RunSummary | null {
  const start = lines[0];
  if (start?.type !== 'run_start') return null;
  const end = lines.find((line) => line.type === 'run_end');
  const steps = lines.filter((line) => line.type === 'text' || line.type === 'tool' || line.type === 'tool_error');
  const last = steps.at(-1);
  const pick = <T>(key: string) => start[key] as T | undefined;
  // The portal request it was about (#132): runs from before it was
  // recorded only say so in their label ("pedido P-2", "pedido P-2 (prototipo)").
  const portalRequest =
    pick<number>('portalRequest') ??
    (/^portal-/.test(String(start.taskType)) ? Number(/^pedido P-(\d+)\b/.exec(String(start.label ?? ''))?.[1]) || undefined : undefined);
  return {
    runId: String(start.runId),
    repo: String(start.repo),
    taskType: String(start.taskType),
    label: String(start.label ?? ''),
    ...(pick<number>('issueNumber') !== undefined ? { issueNumber: pick<number>('issueNumber') } : {}),
    ...(pick<number>('prNumber') !== undefined ? { prNumber: pick<number>('prNumber') } : {}),
    ...(pick<string>('workId') ? { workId: pick<string>('workId') } : {}),
    ...(portalRequest !== undefined ? { portalRequest } : {}),
    ...(pick<number>('meeting') !== undefined ? { meeting: pick<number>('meeting') } : {}),
    ...(pick<number>('sliceIndex') !== undefined ? { sliceIndex: pick<number>('sliceIndex'), sliceTitle: pick<string>('sliceTitle') } : {}),
    ...(pick<string>('group') ? { group: pick<string>('group') } : {}),
    ...(pick<string>('model') ? { model: pick<string>('model') } : {}),
    ...(pick<string>('effort') ? { effort: pick<string>('effort') } : {}),
    account: String(start.account ?? ''),
    ...(start.billing === 'api' ? { billing: 'api' as const } : {}),
    worktree: String(start.worktree ?? ''),
    startedAt: String(start.startedAt),
    ...(end ? { endedAt: String(end.endedAt), durationMs: Number(end.durationMs) } : {}),
    ...(typeof end?.error === 'string' ? { error: end.error } : {}),
    state: end ? (end.outcome as RunOutcome) : pidAlive(start.pid) ? 'running' : 'cut',
    steps: steps.length,
    ...(last ? { lastStep: stepText(last) } : {}),
  };
}

// From the index (platform/agents/runs-store.ts):
// only a run still going is read from its file, for its steps so far and to
// see whether its process is still there. One the file says ended — its end
// never reached the index — is caught up from the file.
export async function listRuns(days: number, now = new Date()): Promise<RunSummary[]> {
  const wanted = new Set(Array.from({ length: days }, (_, i) => localDay(new Date(now.getTime() - i * 24 * 60 * 60 * 1000))));
  const db = getDb();

  return Promise.all((await listRunsDb(db, [...wanted])).map((run) => asItIs(db, run)));
}

// An indexed run as it is now: ended, still going, or cut.
async function asItIs(db: Db, { summary, pid, host }: IndexedRun): Promise<RunSummary> {
  if (summary.endedAt) return summary;

  const path = runPath(summary.runId);
  const live = path && existsSync(path) ? summarizeRun(readRunLines(path)) : null;
  if (live?.endedAt) {
    await putRun(db, live).catch(() => {});
    return live;
  }

  // Only this host can tell whether the process is gone.
  const state = host !== null && host !== thisHost() ? 'running' : (live?.state ?? (pidAlive(pid) ? 'running' : 'cut'));

  return { ...summary, ...(live ? { steps: live.steps, ...(live.lastStep ? { lastStep: live.lastStep } : {}) } : {}), state };
}

// The last run of a type on a work, as it is now. One with no end long past
// an agent's time limit is cut, whatever its pid says: after a restart
// another process may have it, and another host's can't be asked.
export async function lastRunOf(db: Db, of: RunOf, now = new Date()): Promise<RunSummary | null> {
  const found = await lastRunDb(db, of);
  if (!found) return null;

  return unlessOverdue(await asItIs(db, found), now);
}

function unlessOverdue(run: RunSummary, now: Date): RunSummary {
  const overdue = now.getTime() - Date.parse(run.startedAt) > 2 * config.agentTaskTimeoutMs;

  return run.state === 'running' && overdue ? { ...run, state: 'cut' } : run;
}

// A work's own runs that are really going now: what cancelling cuts (#1192).
export async function runningOf(db: Db, of: RunningOf, now = new Date()): Promise<RunSummary[]> {
  const found = await Promise.all((await workRunsGoing(db, of)).map((run) => asItIs(db, run)));

  return found.map((run) => unlessOverdue(run, now)).filter((run) => run.state === 'running');
}

// What the dashboard calls an item: the issue or PR a run was about, or —
// for runs about neither (a release's entry in Novedades, an exploration) — its task and
// label.
export function itemKey(run: Pick<RunSummary, 'repo' | 'issueNumber' | 'prNumber' | 'taskType' | 'label' | 'workId'>): string {
  const number = run.issueNumber ?? run.prNumber;
  if (number !== undefined) return `${run.repo}#${number}`;
  // A work without an issue of the repo on GitHub (#501, B6b): by its id in the model.
  return run.workId !== undefined ? workRunKey(run.workId) : `${run.repo}:${run.taskType}:${run.label}`;
}

// The key of the runs of a work that has no issue of its repo on GitHub.
export const workRunKey = (workId: string) => `work:${workId}`;

const TAIL_BYTES = 2 * 1024 * 1024;

function tail(path: string): string {
  const { size } = statSync(path);
  const length = Math.min(size, TAIL_BYTES);
  const buffer = Buffer.alloc(length);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, buffer, 0, length, size - length);
  } finally {
    closeSync(fd);
  }
  return buffer.toString('utf8');
}

export interface TickInfo {
  lastTickAt?: string;
  lastTickDurationMs?: number;
  lastEventAt?: string;
  // The repos whose tick goes over its target (#504).
  slow: SlowTicks[];
}

// From the metrics the tick and the event handlers write to the daily log
// (tick.ts): the last tick_complete and the last event_complete, today's or
// yesterday's, and the repos whose last ticks went over the target.
export function readTickInfo(now = new Date(), dir = logsDir()): TickInfo {
  const info: TickInfo = { slow: [] };
  const days = [localDay(new Date(now.getTime() - 24 * 60 * 60 * 1000)), localDay(now)];
  const paths = days.map((day) => join(dir, `tick-${day}.log`)).filter((path) => existsSync(path));
  info.slow = slowTicks(paths);
  for (const path of [...paths].reverse()) {
    for (const line of tail(path).split('\n').reverse()) {
      if (!line.startsWith('{"event":"')) continue;
      if (!info.lastTickAt && line.startsWith('{"event":"tick_complete"')) {
        try {
          const metric = JSON.parse(line) as { ts: string; durationMs: number };
          info.lastTickAt = metric.ts;
          info.lastTickDurationMs = metric.durationMs;
        } catch {
          // Cut by the tail's start.
        }
      } else if (!info.lastEventAt && line.startsWith('{"event":"event_complete"')) {
        try {
          info.lastEventAt = (JSON.parse(line) as { ts: string }).ts;
        } catch {
          // Cut by the tail's start.
        }
      }
      if (info.lastTickAt && info.lastEventAt) return info;
    }
  }
  return info;
}

// Out of the end of yesterday's and today's logs (`paths`, oldest first), the
// same read as the last tick: a repo with fewer ticks in there isn't judged.
// Every snapshot asks, so it's kept while the logs don't change.
let slowMemo: { key: string; slow: SlowTicks[] } | null = null;
function slowTicks(paths: string[]): SlowTicks[] {
  const key = paths
    .map((path) => {
      const { size, mtimeMs } = statSync(path);
      return `${path}:${size}:${mtimeMs}`;
    })
    .join('|');
  if (slowMemo?.key !== key) slowMemo = { key, slow: overBudget(paths.flatMap((path) => tickMetricsOf(tail(path)))) };
  return slowMemo.slow;
}

// How loaded the runner's machine is, for the status bar: CPU used since the
// last read (every core together, 0–1) and the memory in use (0–1). The
// first read, or one after a long while, has no interval to measure, so its
// CPU is the last minute's load average over the cores instead.
export interface HostLoad {
  cpu: number;
  ram: number;
  cores: number;
  load: number[];
  memUsedBytes: number;
  memTotalBytes: number;
}

const CPU_SAMPLE_MAX_AGE_MS = 5 * 60_000;
let lastCpu: { at: number; idle: number; total: number } | null = null;

function cpuTimes(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

// MemAvailable, not MemFree: on Linux the page cache counts as free memory
// the kernel gives back, and os.freemem() leaves it out.
function memAvailable(meminfo = '/proc/meminfo'): number {
  try {
    const kb = /^MemAvailable:\s+(\d+) kB/m.exec(readFileSync(meminfo, 'utf8'));
    if (kb) return Number(kb[1]) * 1024;
  } catch {
    // Not Linux: what node knows.
  }
  return freemem();
}

export function hostLoad(now = Date.now(), meminfo?: string): HostLoad {
  const cores = cpus().length || 1;
  const load = loadavg();
  const times = cpuTimes();
  let cpu = Math.min(1, load[0] / cores);
  if (lastCpu && now - lastCpu.at <= CPU_SAMPLE_MAX_AGE_MS && times.total > lastCpu.total) {
    cpu = 1 - (times.idle - lastCpu.idle) / (times.total - lastCpu.total);
  }
  lastCpu = { at: now, ...times };
  const total = totalmem();
  const used = Math.max(0, total - memAvailable(meminfo));
  return {
    cpu: Math.max(0, Math.min(1, cpu)),
    ram: total ? used / total : 0,
    cores,
    load: load.map((n) => Math.round(n * 100) / 100),
    memUsedBytes: used,
    memTotalBytes: total,
  };
}

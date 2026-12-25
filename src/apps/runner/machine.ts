import { readFile, statfs } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import { statusOf } from '@platform/agents/program/programs.js';
import type { Follow } from './follow.js';
import type { MachineState } from '@platform/runners/protocol.js';

// How this machine is, for the central node's beat (#1340).

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }

  return { idle, total };
}

// What a program could still take; freemem() counts the disk cache as used.
async function memAvailable(): Promise<number> {
  const kb = /^MemAvailable:\s+(\d+) kB/m.exec(await readFile('/proc/meminfo', 'utf8').catch(() => ''))?.[1];

  return kb ? Number(kb) * 1024 : freemem();
}

// The agent's program, only while it isn't ready.
async function programState(): Promise<MachineState['program']> {
  const status = await statusOf('claude');
  if (!status || status.step === 'installed') return undefined;

  const { name, step, got, bytes, elapsedMs, quietMs, why, retryAt } = status;

  return { name, step, got, bytes, elapsedMs, quietMs, why, retryAt };
}

// A shorter sample says nothing: a command that ends right away waits for one.
const MIN_SAMPLE_MS = 250;

let last = { at: Date.now(), ...cpuTimes() };

// `cpu`: what was used since the call before.
export async function machineState(dir: string, follow?: Follow): Promise<MachineState> {
  const short = MIN_SAMPLE_MS - (Date.now() - last.at);
  if (short > 0) await new Promise((resolve) => setTimeout(resolve, short));

  const now = cpuTimes();
  const total = now.total - last.total;
  const cpu = total > 0 ? 1 - (now.idle - last.idle) / total : 0;
  last = { at: Date.now(), ...now };
  const [available, disk, program] = await Promise.all([memAvailable(), statfs(dir), programState()]);

  return {
    cores: cpus().length || 1,
    cpu: Math.min(1, Math.max(0, cpu)),
    memUsedBytes: Math.max(0, totalmem() - available),
    memTotalBytes: totalmem(),
    diskFreeBytes: disk.bavail * disk.bsize,
    ...(program ? { program } : {}),
    ...follow?.state(),
  };
}

import { host } from '@platform/host/host.js';
import { appEnv } from './env.js';
import { composeArgs, readState } from './state.js';
import { maskVars, type AppVars } from './vars.js';

// The services of an app up that went down: `compose up -d` returns once
// they start, and one that dies after (out of memory, a process that
// fails) leaves the rest of the app answering.

export interface CrashedService {
  service: string;
  exitCode: number;
  // The kernel killed it, or a process of it, for lack of memory.
  oom: boolean;
}

interface ComposePs {
  ID: string;
  Service: string;
  State: string;
  ExitCode: number;
}

const TIMEOUT_MS = 20_000;

async function compose(dir: string, args: string[]): Promise<string | null> {
  const state = await readState(dir);
  if (!state?.composeFile) return null;

  return (await host().exec('docker', [...composeArgs(state), ...args], { cwd: dir, env: appEnv(), timeout: TIMEOUT_MS })).stdout;
}

// `docker compose ps --format json`: one object per line, or, in older
// versions, all of them in an array.
export function parseComposePs(stdout: string): ComposePs[] {
  const text = stdout.trim();
  if (!text) return [];
  if (text.startsWith('[')) return JSON.parse(text) as ComposePs[];

  return text.split('\n').map((line) => JSON.parse(line) as ComposePs);
}

// One that ended well (an init job) isn't down: it finished.
const isDown = (c: ComposePs) => c.State === 'dead' || c.State === 'restarting' || (c.State === 'exited' && c.ExitCode !== 0);

export async function crashedServices(dir: string): Promise<CrashedService[]> {
  const down = parseComposePs((await compose(dir, ['ps', '-a', '--no-trunc', '--format', 'json'])) ?? '').filter(isDown);
  if (down.length === 0) return [];

  const ids = down.map((c) => c.ID);
  const { stdout } = await host().exec('docker', ['inspect', '--format', '{{.Id}} {{.State.OOMKilled}}', ...ids], { env: appEnv(), timeout: TIMEOUT_MS });
  const killed = new Set(
    stdout
      .split('\n')
      .filter((line) => line.endsWith(' true'))
      .map((line) => line.split(' ')[0]),
  );

  return down.map((c) => ({ service: c.Service, exitCode: c.ExitCode, oom: killed.has(c.ID) }));
}

// The end of what `services` printed, without the values of the variables.
export async function serviceLogs(dir: string, services: string[] | 'all', vars: AppVars = {}, lines = 40): Promise<string> {
  if (services.length === 0) return '';

  return maskVars((await compose(dir, ['logs', '--no-color', '--tail', String(lines), ...(services === 'all' ? [] : services)])) ?? '', vars);
}

// Starts again a service that went down, with its container and its data.
export async function startService(dir: string, service: string): Promise<void> {
  await compose(dir, ['start', service]);
}

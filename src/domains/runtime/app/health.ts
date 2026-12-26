import { join } from 'node:path';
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
// Each service has ten seconds to stop before Docker kills it.
const RESTART_TIMEOUT_MS = 3 * 60_000;

async function compose(dir: string, args: string[], timeout = TIMEOUT_MS): Promise<string | null> {
  const state = await readState(dir);
  if (!state?.composeFile) return null;

  return (await host().exec('docker', [...composeArgs(state), ...args], { cwd: dir, env: appEnv(), timeout })).stdout;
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

interface Mounts {
  services?: Record<string, { volumes?: Array<{ type?: string; source?: string } | string> }>;
}

// Restarts the running services that read their code from the checkout, for
// one that only loads it when it starts: those that mount a file of
// `changed`, or, when none does, all that mount the checkout. The rest (the
// database) goes on, so the steps that follow don't have to wait for it, and
// a job that ended isn't run again. Returns their names.
export async function restartCode(dir: string, changed: string[]): Promise<string[]> {
  const state = await readState(dir);
  if (!state?.composeFile) return [];

  const { services = {} } = JSON.parse(await host().fs.readFile(state.composeFile, 'utf8')) as Mounts;
  const running = parseComposePs((await compose(dir, ['ps', '--format', 'json'])) ?? '')
    .filter((c) => c.State === 'running' || c.State === 'restarting')
    .map((c) => c.Service);
  const mounting = (has: (source: string) => boolean) =>
    Object.keys(services).filter(
      (name) =>
        running.includes(name) && services[name].volumes?.some((v) => typeof v === 'object' && v.type === 'bind' && v.source !== undefined && has(v.source)),
    );
  const files = changed.map((file) => join(dir, file));
  const touched = mounting((source) => files.some((file) => file === source || file.startsWith(`${source}/`)));
  const names = touched.length ? touched : mounting((source) => source === dir || source.startsWith(`${dir}/`));
  if (names.length) await compose(dir, ['restart', ...names], RESTART_TIMEOUT_MS);

  return names;
}

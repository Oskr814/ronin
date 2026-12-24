import { join } from 'node:path';
import { host } from '@platform/host/host.js';
import type { AgentUser } from '../own-user.js';
import { AGENT_ENV_KEYS } from '../sealed-env.js';
import { renderTools, type AgentSetup } from './manifest.js';

// The steps of a repo's `agent.setup` (setup.ts) and what they leave for a
// run, on any machine: a runner (#1340) prepares it with this too, without
// ronin's config.

export interface AgentTools {
  // ready: in the run's environment; failed: the agent is told, and goes on.
  status: 'ready' | 'failed';
  dir: string;
  // What the run adds: its environment, and what goes before its PATH.
  env: Record<string, string>;
  path: string[];
  steps: string[];
  error?: string;
}

const DEFAULT_STEP_SECONDS = 30 * 60;

export const setupTimeoutMs = (setup: AgentSetup): number => setup.steps.reduce((sum, s) => sum + (s.timeoutSeconds ?? DEFAULT_STEP_SECONDS) * 1000, 0);

export function toolsOf(setup: AgentSetup, dir: string, status: AgentTools['status'], error?: string): AgentTools {
  return {
    status,
    dir,
    env: { RONIN_TOOLS: dir, ...Object.fromEntries(Object.entries(setup.env ?? {}).map(([k, v]) => [k, renderTools(v, dir)])) },
    path: (setup.path ?? []).map((p) => renderTools(p, dir)),
    steps: setup.steps.map((s) => s.name ?? s.run),
    ...(error ? { error } : {}),
  };
}

// The PATH of a run with the tools before it.
export function withToolsPath(tools: AgentTools | null, path: string): string {
  return tools?.status === 'ready' && tools.path.length ? [...tools.path, path].join(':') : path;
}

// Nothing of ronin's environment: what a sealed run keeps (sealed-env.ts),
// HOME inside the cache, so what the tools install by default stays there,
// and the block's own.
export function setupEnv(setup: AgentSetup, dir: string, user: AgentUser | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of AGENT_ENV_KEYS) if (process.env[key] !== undefined) env[key] = process.env[key];

  const tools = toolsOf(setup, dir, 'ready');

  return {
    ...env,
    ...(user ? { USER: user.name, LOGNAME: user.name } : {}),
    ...tools.env,
    HOME: join(dir, 'home'),
    CI: 'true',
    PATH: withToolsPath(tools, process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'),
  };
}

// In `work`, a copy of the base branch, as `user`, who owns it and `dir`.
export async function runSteps(setup: AgentSetup, at: { dir: string; work: string; logFile: string; user: AgentUser | null }): Promise<void> {
  const { dir, work, logFile, user } = at;
  const env = setupEnv(setup, dir, user);
  const ids = user ? { uid: user.uid, gid: user.gid } : {};
  for (const step of setup.steps) {
    await host().runLogged(renderTools(step.run, dir), {
      cwd: join(work, step.cwd ?? '.'),
      env,
      logFile,
      timeoutMs: (step.timeoutSeconds ?? DEFAULT_STEP_SECONDS) * 1000,
      ...ids,
    });
  }
}

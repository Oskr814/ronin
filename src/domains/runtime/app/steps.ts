import { join } from 'node:path';
import { getFreePort } from '@platform/git/worktree.js';
import { log } from '@platform/logger.js';
import { AGENT_ENV_KEYS } from '@platform/integrations/claude/process.js';
import { host } from '@platform/host/host.js';
import { APP_PROCESS_ENV } from '@platform/workers/process.js';
import { namedPortsIn, publicizeTemplate, publicPortsIn, renderTemplate, usesCompose } from '@domains/runtime/manifest.js';
import type { AppStep, TemplateContext, AppState, AppUpOptions } from '@domains/runtime/types.js';
import { stackCommand } from '@domains/runtime/confine.js';
import { appEnv } from './env.js';
import { composeArgs, stateDirOf, writeState } from './state.js';

// How a step runs: as ronin, with appEnv; or, for an agent's checkout, as
// the agent's user with an environment built from scratch. A step there
// that uses the stack ({{compose}}) needs ronin's Docker: it goes through
// stackStep instead.
function stepProcess(state: AppState, extra: Record<string, string>): { env: NodeJS.ProcessEnv; uid?: number; gid?: number } {
  if (!state.as) return { env: appEnv(extra) };
  const env: NodeJS.ProcessEnv = {};
  for (const key of AGENT_ENV_KEYS) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, { HOME: state.as.home, USER: state.as.name, LOGNAME: state.as.name, CI: 'true', [APP_PROCESS_ENV]: '1' }, extra);
  return { env, uid: state.as.uid, gid: state.as.gid };
}

const quote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;

// A step of an agent's checkout that uses the stack, as ronin: only a
// command in one of its containers (confine.ts's stackCommand), each word
// quoted, so sh runs nothing but docker.
function stackStep(state: AppState, template: string, ctx: TemplateContext): string {
  return ['docker', ...composeArgs(state), ...stackCommand(template, ctx)].map(quote).join(' ');
}

// Any answer below 500 counts as up: a 404 on "/" still means the server is
// listening, which is all a readiness check needs.
export async function waitForUrl(url: string, timeoutMs: number, intervalMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (response.status < 500) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = (error as Error).message;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`${url} no respondió en ${Math.round(timeoutMs / 1000)}s (último error: ${lastError})`);
}

// Everything a template needs before it can render: its named ports, and —
// when the caller publishes the app on ports of its own — the public port
// of every `{{public.…}}` it references.
export async function reservePorts(templates: string[], ctx: TemplateContext, options: AppUpOptions): Promise<void> {
  for (const name of templates.flatMap(namedPortsIn)) {
    if (ctx.port[name] === undefined) ctx.port[name] = await getFreePort();
  }
  if (!options.publicPort) return;
  for (const local of templates.flatMap((t) => publicPortsIn(t, ctx))) {
    ctx.publicPorts ??= {};
    ctx.publicPorts[String(local)] ??= await options.publicPort(local);
  }
}

export interface StepRun {
  appName: string;
  dir: string;
  state: AppState;
  ctx: TemplateContext;
  options: AppUpOptions;
  logFile: string;
}

// How a step is named in logs and in what a preview tells the PR.
export function stepLabel(step: AppStep): string {
  if ('compose' in step) return 'compose';
  if ('run' in step) return step.name ?? step.run;
  if ('start' in step) return step.name;
  return step.name ?? step.wait;
}

// One step of the manifest, on the app's stack and ports. A `start` whose
// process is already running (appRerun) stops it first, so the step
// restarts it.
export async function runStep(step: AppStep, run: StepRun): Promise<void> {
  const { appName, dir, state, ctx, options, logFile } = run;
  if ('compose' in step) {
    log.info(`app ${appName}: docker compose up (${state.project})`);
    await host().runLogged(`docker ${composeArgs(state).join(' ')} up -d --build`, { cwd: dir, env: appEnv(), logFile, timeoutMs: 20 * 60_000 });
  } else if ('run' in step) {
    await reservePorts([step.run, ...Object.values(step.env ?? {})], ctx, options);
    const env = Object.fromEntries(Object.entries(step.env ?? {}).map(([k, v]) => [k, renderTemplate(v, ctx)]));
    log.info(`app ${appName}: ${stepLabel(step)}`);
    const timeoutMs = (step.timeoutSeconds ?? 600) * 1000;
    if (state.as && usesCompose(step.run)) await host().runLogged(stackStep(state, step.run, ctx), { cwd: dir, env: appEnv(env), logFile, timeoutMs });
    else await host().runLogged(renderTemplate(step.run, ctx), { cwd: join(dir, step.cwd ?? '.'), ...stepProcess(state, env), logFile, timeoutMs });
  } else if ('start' in step) {
    // A no-op without a public host: {{public.…}} renders the same
    // loopback URL — see publicizeTemplate.
    if (state.as && usesCompose(step.start)) throw new Error(`en un checkout del agente, un proceso que queda corriendo no usa el stack: "${step.start}"`);
    const envTemplates = Object.entries(step.env ?? {}).map(([k, v]) => [k, publicizeTemplate(v)] as const);
    await reservePorts([step.start, ...envTemplates.map(([, v]) => v)], ctx, options);
    const env = Object.fromEntries(envTemplates.map(([k, v]) => [k, renderTemplate(v, ctx)]));
    const running = state.processes.find((p) => p.name === step.name);
    if (running) {
      log.info(`app ${appName}: reiniciando ${step.name}`);
      await host().stopGroup(running.pid);
      state.processes = state.processes.filter((p) => p !== running);
    } else {
      log.info(`app ${appName}: arrancando ${step.name}`);
    }
    const pid = host().startLogged(renderTemplate(step.start, ctx), {
      cwd: join(dir, step.cwd ?? '.'),
      ...stepProcess(state, env),
      logFile: join(await stateDirOf(dir), `${step.name}.log`),
    });
    state.processes.push({ name: step.name, pid });
    await writeState(dir, state);
  } else {
    await reservePorts([step.wait], ctx, options);
    const url = renderTemplate(step.wait, ctx);
    log.info(`app ${appName}: esperando ${step.name ?? url}`);
    await waitForUrl(url, (step.timeoutSeconds ?? 300) * 1000);
  }
}

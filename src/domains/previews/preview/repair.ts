import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { refreshWorkshop } from '@platform/agents/workshop.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { appStateDir, maskVars, type AppVars } from '@domains/runtime/app.js';
import { confineSteps } from '@domains/runtime/confine.js';
import { APP_MANIFEST_FILE, parseAppManifest, type AppManifest } from '@domains/runtime/manifest.js';
import { RONIN_AUTHOR, saveManifestVersion } from '@domains/runtime/manifest-store.js';
import { previewTask } from '../prompts.js';
import { withOutputDir } from './data.js';

// How the app comes up is ronin's to keep (#925): when a preview's app fails
// on a step, an agent reads the failure and the repo and fixes the
// manifest, and ronin tries again with it. With no manifest at all, the
// same agent writes the first one. What brings the app up is saved as the
// manifest's new version, with the agent's reason. See docs/DESIGN.md §11.2.

// How many times a failure is handed to the agent, per preview.
export const MAX_REPAIRS = 2;

// The file the agent leaves its reason in, next to the manifest.
const REASON_FILE = 'motivo.txt';

// appUp failed on a step: what a repair may fix. Anything else (no app by
// that name, the PR can't be compared) isn't the manifest's.
export class AppUpFailure extends Error {
  constructor(
    readonly original: Error,
    readonly appName: string,
    readonly logs: string,
    // The variables it says it lacks (missing-vars.ts).
    readonly missing: string[] = [],
  ) {
    super(original.message);
    this.name = 'AppUpFailure';
  }
}

// The preview failed even after the agent's repairs: the original error,
// and what the agent tried.
export class ManifestRepairFailed extends Error {
  constructor(
    message: string,
    readonly tried: string[],
    readonly missing: string[] = [],
  ) {
    super(message);
    this.name = 'ManifestRepairFailed';
  }
}

// What the agent is asked: `current` null to write the first one.
export interface RepairRequest {
  current: string | null;
  appName?: string;
  failure?: { error: string; logs: string };
  tried: string[];
}

export type AskForManifest = (request: RepairRequest) => Promise<{ text: string; reason: string }>;

// The agent's manifest, checked before anything of it runs: a manifest, the
// app the preview chose still in it, and, in an agent's checkout, steps that
// only use the stack as confine.ts allows.
export function validateAgentManifest(text: string, opts: { appName?: string; confined: boolean }): AppManifest {
  const manifest = parseAppManifest(text);
  if (opts.appName && !manifest.apps[opts.appName]) throw new Error(`el manifiesto ya no define la aplicación "${opts.appName}"`);
  if (opts.confined) for (const app of Object.values(manifest.apps)) confineSteps(app.steps);

  return manifest;
}

const firstLine = (text: string) => text.split('\n')[0].trim().slice(0, 300);

// What the agent left: the manifest and its reason, checked. The same
// manifest as before is no repair.
export function readAgentOutput(text: string | null, reasonText: string | null, request: RepairRequest, confined: boolean): { text: string; reason: string } {
  if (text === null) throw new Error(`el agente no dejó un ${APP_MANIFEST_FILE}`);

  const reason = firstLine(reasonText ?? '');
  if (!reason) throw new Error('el agente no dijo qué cambió');

  const parsed = validateAgentManifest(text, { ...(request.appName ? { appName: request.appName } : {}), confined });
  if (request.current !== null && JSON.stringify(parsed) === JSON.stringify(parseAppManifest(request.current))) {
    throw new Error('el agente dejó el manifiesto igual');
  }

  return { text: text.endsWith('\n') ? text : `${text}\n`, reason };
}

// The end of each of the app's logs (up.log, each `start`'s), for the
// agent: without the values of its variables, taken out before it's cut.
export async function failureLogs(dir: string, vars: AppVars = {}, maxChars = 6_000): Promise<string> {
  const stateDir = await appStateDir(dir);
  const names = await host()
    .fs.readdir(stateDir)
    .catch(() => [] as string[]);
  const parts: string[] = [];
  for (const name of names.filter((n) => n.endsWith('.log')).sort()) {
    const text = await host()
      .fs.readFile(join(stateDir, name), 'utf8')
      .catch(() => '');
    if (text.trim())
      parts.push(
        `==> ${name} <==\n${maskVars(text, vars)
          .trim()
          .slice(-Math.floor(maxChars / 2))}`,
      );
  }

  return parts.join('\n\n').slice(-maxChars);
}

// The agent, sealed in the PR's workshop: it leaves the manifest and its
// reason in its output dir. Whatever it tried in the checkout goes back to
// the PR's branch after (ignored files, like node_modules, stay).
export function agentForManifest(opts: { prNumber: number; dir: string; branch: string; confined: boolean }): AskForManifest {
  return async (request) => {
    try {
      return await withOutputDir(opts.prNumber, 'manifest', async (out) => {
        await runAgentTask(
          previewTask({
            type: 'preview-app-manifest',
            prNumber: opts.prNumber,
            checkoutDir: opts.dir,
            outputDir: out,
            current: request.current,
            ...(request.appName ? { appName: request.appName } : {}),
            ...(request.failure ? { failure: request.failure } : {}),
            ...(request.tried.length ? { tried: request.tried } : {}),
            confined: opts.confined,
          }),
        );
        const read = (name: string) =>
          host()
            .fs.readFile(join(out, name), 'utf8')
            .catch(() => null);

        return readAgentOutput(await read(APP_MANIFEST_FILE), await read(REASON_FILE), request, opts.confined);
      });
    } finally {
      await refreshWorkshop(opts.dir, opts.branch, `preview #${opts.prNumber}`).catch((error) =>
        log.error(`preview pull request #${opts.prNumber}: no se pudo limpiar el checkout después de ajustar el manifiesto`, error),
      );
    }
  };
}

// The new version, by ronin's agent, with its reason.
export async function saveRepairedManifest(text: string, reason: string): Promise<void> {
  await saveManifestVersion(activeRepo().productRepo, { text, by: RONIN_AUTHOR, why: reason });
}

// Brings the app up with `manifest`, and when it fails on a step, asks the
// agent for a fixed one and tries again, up to MAX_REPAIRS times. With no
// manifest, the agent writes the first one. `learned`: the reason of the
// manifest that brought it up, when it's the agent's, already saved. A
// failure that isn't a step's, or once the preview was stopped, goes on as
// it came.
export async function upWithRepair<T>(opts: {
  prNumber: number;
  manifest: string | null;
  // The error when there's no manifest, to throw if none can be written.
  missing?: Error;
  up: (manifest: string) => Promise<T>;
  ask: AskForManifest;
  save?: (text: string, reason: string) => Promise<void>;
  stopped?: () => Promise<boolean>;
}): Promise<{ value: T; manifest: string; learned?: string }> {
  const save = opts.save ?? saveRepairedManifest;
  const tried: string[] = [];
  let manifest = opts.manifest;
  let reason: string | undefined;
  if (manifest === null) {
    try {
      ({ text: manifest, reason } = await opts.ask({ current: null, tried: [...tried] }));
    } catch (error) {
      log.error(`preview pull request #${opts.prNumber}: el agente no pudo escribir el manifiesto`, error);
      throw new ManifestRepairFailed((opts.missing ?? (error as Error)).message, [`Escribir uno desde el repositorio: ${firstLine((error as Error).message)}`]);
    }
    log.info(`preview pull request #${opts.prNumber}: el agente escribió el manifiesto (${reason})`);
    tried.push(reason);
  }

  let first: AppUpFailure | null = null;
  for (let repairs = 0; ; repairs++) {
    try {
      const value = await opts.up(manifest);
      if (reason) await save(manifest, reason).catch((error) => log.error(`preview pull request #${opts.prNumber}: no se pudo guardar el manifiesto`, error));

      return { value, manifest, ...(reason ? { learned: reason } : {}) };
    } catch (error) {
      if (!(error instanceof AppUpFailure)) throw error;

      first ??= error;
      if (tried.length) tried[tried.length - 1] += ` → siguió fallando: ${firstLine(error.message)}`;
      if (repairs >= MAX_REPAIRS || (await opts.stopped?.())) throw giveUp(first, tried);

      try {
        ({ text: manifest, reason } = await opts.ask({
          current: manifest,
          appName: error.appName,
          failure: { error: error.message, logs: error.logs },
          tried: [...tried],
        }));
      } catch (askError) {
        log.error(`preview pull request #${opts.prNumber}: el agente no pudo arreglar el manifiesto`, askError);
        tried.push(`No se pudo ajustar: ${firstLine((askError as Error).message)}`);
        throw giveUp(first, tried);
      }
      log.info(`preview pull request #${opts.prNumber}: el agente ajustó el manifiesto (${reason}), se vuelve a intentar`);
      tried.push(reason);
    }
  }
}

// The original failure, with what was tried, when something was, and the variables it lacks.
function giveUp(first: AppUpFailure, tried: string[]): Error {
  return tried.length || first.missing.length ? new ManifestRepairFailed(first.original.message, tried, first.missing) : first.original;
}

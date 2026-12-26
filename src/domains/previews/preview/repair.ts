import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { refreshWorkshop } from '@platform/agents/workshop.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { appDown, appStateDir, maskVars, type AppVars } from '@domains/runtime/app.js';
import { confineSteps } from '@domains/runtime/confine.js';
import { APP_MANIFEST_FILE, parseAppManifest, type AppManifest } from '@domains/runtime/manifest.js';
import { RONIN_AUTHOR, saveManifestVersion } from '@domains/runtime/manifest-store.js';
import { previewTask } from '../prompts.js';
import type { PreviewCheck } from '../types.js';
import type { PreviewProblem } from './check.js';
import { previewStack, withOutputDir } from './data.js';
import type { DraftStore } from './draft.js';
import { manifestTries, type TryManifest } from './try-up.js';

// How the app comes up is ronin's to keep (#925): when a preview's app fails
// on a step, an agent reads the failure and the repo and fixes the
// manifest, and ronin tries again with it. With no manifest at all, the
// same agent writes the first one. What brings the app up is saved as the
// manifest's new version, with the agent's reason. So it goes for an app that
// comes up and doesn't work (check.ts). See docs/DESIGN.md §11.2.
//
// The agent tries what it writes before leaving it (#1442, try-up.ts), and
// what a preview that failed got to stays as the PR's draft (draft.ts).

// How many times a failure is handed to the agent, per preview.
export const MAX_REPAIRS = 2;

// The file the agent leaves its reason in, next to the manifest.
const REASON_FILE = 'motivo.txt';
// Instead of a manifest, when the app is up and what's wrong isn't its.
const DIAGNOSIS_FILE = 'diagnostico.txt';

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
  // The app came up, and is still up: what failed is its check.
  running?: boolean;
  tried: string[];
}

// A manifest and why, or why the manifest has nothing to do with it.
export type AgentAnswer = { text: string; reason: string } | { diagnosis: string };

// `tryUp`: how a manifest does, for the agent to try it while it works.
export type AskForManifest = (request: RepairRequest, tryUp: TryManifest) => Promise<AgentAnswer>;

// The agent's manifest, checked before anything of it runs: a manifest, the
// app the preview chose still in it, and, in an agent's checkout, steps that
// only use the stack as confine.ts allows.
export function validateAgentManifest(text: string, opts: { appName?: string; confined: boolean }): AppManifest {
  const manifest = parseAppManifest(text);
  if (opts.appName && !manifest.apps[opts.appName]) throw new Error(`el manifiesto ya no define la aplicación "${opts.appName}"`);
  if (opts.confined) for (const app of Object.values(manifest.apps)) confineSteps(app.steps);

  return manifest;
}

// The reason of a manifest the agent tried and didn't get to leave with its own.
const UNFINISHED = 'Lo último que se probó en la preview anterior';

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
  return async (request, tryUp) => {
    try {
      return await withOutputDir(opts.prNumber, 'manifest', async (out) => {
        const read = (name: string) =>
          host()
            .fs.readFile(join(out, name), 'utf8')
            .catch(() => null);
        const tries = manifestTries({
          read: () => read(APP_MANIFEST_FILE),
          validate: (text) => void validateAgentManifest(text, { ...(request.appName ? { appName: request.appName } : {}), confined: opts.confined }),
          tryUp,
          cut: () => appDown(opts.dir),
        });
        const stack = await previewStack(opts.dir, opts.prNumber);

        try {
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
              app: { ...stack, up: tries.up },
              ...(request.running ? { running: true } : {}),
              confined: opts.confined,
            }),
          );
        } finally {
          // Nothing else touches the app while a try is on it.
          await tries.close();
        }

        const diagnosis = firstLine((request.running && (await read(DIAGNOSIS_FILE))) || '');
        if (diagnosis) return { diagnosis };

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

// How bringing it up ended: up, with what its check found, or down.
type Attempt<T> = { value: T; problem: PreviewProblem | null } | { failure: AppUpFailure };

interface UpWithRepair<T> {
  prNumber: number;
  manifest: string | null;
  // The error when there's no manifest, to throw if none can be written.
  missing?: Error;
  up: (manifest: string) => Promise<T>;
  // Whether what came up works (check.ts).
  check?: (value: T) => Promise<PreviewProblem | null>;
  ask: AskForManifest;
  save?: (text: string, reason: string) => Promise<void>;
  // What an earlier preview of the PR got to, and where this one leaves it.
  draft?: DraftStore;
  stopped?: () => Promise<boolean>;
}

async function attempt<T>(opts: UpWithRepair<T>, manifest: string): Promise<Attempt<T>> {
  let value: T;
  try {
    value = await opts.up(manifest);
  } catch (error) {
    if (!(error instanceof AppUpFailure)) throw error;
    return { failure: error };
  }

  const problem = await opts.check?.(value).catch((error: unknown) => {
    log.error(`preview pull request #${opts.prNumber}: no se pudo comprobar, se entrega sin comprobar`, error);
    return null;
  });

  return { value, problem: problem ?? null };
}

// Brings the app up with `manifest`, and when it fails on a step, or comes
// up and doesn't work, asks the agent for a fixed one and tries again, up to
// MAX_REPAIRS times. With no manifest, the agent writes the first one.
// `learned`: the reason of the manifest that brought it up, when it's the
// agent's, already saved. A failure that isn't a step's, or once the
// preview was stopped, goes on as it came.
//
// An app that comes up is handed over: with `problem` when it
// doesn't work and the agent couldn't fix it, or says it isn't the
// manifest's. Then it's on the first manifest that came up, not on one the
// agent tried in vain, which isn't saved. Only if that one doesn't come up
// this time does it fail, saying what was wrong before too.
//
// What the agent leaves is brought up once more after its run, on the clean
// checkout: a try of its own may have counted on something it left there.
export async function upWithRepair<T>(opts: UpWithRepair<T>): Promise<{ value: T; manifest: string; learned?: string; problem?: PreviewCheck }> {
  const save = opts.save ?? saveRepairedManifest;
  let draft = (await opts.draft?.read()) ?? null;
  const tried: string[] = draft ? [...draft.tried] : [];
  // The last of `tried` is of a manifest that hasn't been brought up yet.
  let untold = false;
  let manifest = opts.manifest;
  let reason: string | undefined;
  // The last manifest of the agent's that was brought up, for the draft, and
  // whether the app was left as one of its tries.
  let latest: { text: string; reason: string } | null = draft;
  let touched = false;
  const tryUp: TryManifest = async (text) => {
    touched = true;
    latest = { text, reason: UNFINISHED };
    const out = await attempt(opts, text);

    return 'failure' in out ? { failed: out.failure.message, logs: out.failure.logs } : { problem: out.problem?.evidence ?? null };
  };
  const fail = async (failure: AppUpFailure, attempts: string[]): Promise<Error> => {
    if (latest && !(await opts.stopped?.())) await opts.draft?.write({ ...latest, tried });

    return giveUp(failure, attempts);
  };

  if (manifest === null && draft) {
    ({ text: manifest, reason } = draft);
    draft = null;
    log.info(`preview pull request #${opts.prNumber}: sigue desde el manifiesto que dejó la preview anterior (${reason})`);
  } else if (manifest === null) {
    try {
      const first = await opts.ask({ current: null, tried: [...tried] }, tryUp);
      if ('diagnosis' in first) throw new Error(first.diagnosis);
      ({ text: manifest, reason } = first);
    } catch (error) {
      log.error(`preview pull request #${opts.prNumber}: el agente no pudo escribir el manifiesto`, error);
      if (latest) await opts.draft?.write({ ...latest, tried });
      throw new ManifestRepairFailed((opts.missing ?? (error as Error)).message, [`Escribir uno desde el repositorio: ${firstLine((error as Error).message)}`]);
    }
    log.info(`preview pull request #${opts.prNumber}: el agente escribió el manifiesto (${reason})`);
    tried.push(reason);
    untold = true;
  }

  const handOver = async (value: T, up: { manifest: string; reason?: string }, problem?: PreviewCheck) => {
    if (up.reason)
      await save(up.manifest, up.reason).catch((error) => log.error(`preview pull request #${opts.prNumber}: no se pudo guardar el manifiesto`, error));

    await opts.draft?.drop();

    return { value, manifest: up.manifest, ...(up.reason ? { learned: up.reason } : {}), ...(problem ? { problem } : {}) };
  };

  let first: AppUpFailure | null = null;
  // The first manifest that came up, and what was wrong with it.
  let served: { manifest: string; reason?: string; problem: PreviewProblem; before: number } | null = null;
  let repairs = 0;
  for (;;) {
    touched = false;
    if (reason) latest = { text: manifest, reason };
    const out = await attempt(opts, manifest).catch(async (error: unknown) => {
      // Not a step's: a draft that can't even be tried would only get in the way again.
      if (manifest !== opts.manifest) await opts.draft?.drop();
      throw error;
    });
    const up = 'value' in out;
    if (up && !out.problem?.repairable) return handOver(out.value, { manifest, reason }, out.problem ? { problems: out.problem.lines } : undefined);

    const wrong = up ? out.problem!.lines[0] : firstLine(out.failure.message);
    if (untold) tried[tried.length - 1] += ` → siguió fallando: ${wrong}`;
    untold = false;
    if (up) served ??= { manifest, reason, problem: out.problem!, before: tried.length };
    else first ??= out.failure;

    // The PR's draft goes before asking: it's already past this failure.
    if (!up && draft) {
      ({ text: manifest, reason } = draft);
      draft = null;
      log.info(`preview pull request #${opts.prNumber}: prueba el manifiesto que dejó la preview anterior (${reason})`);
      continue;
    }

    const current = manifest;
    const giveIn = async (diagnosis?: string) => {
      if (!served) throw await fail(first!, tried);

      const { problem, before } = served;
      const since = tried.slice(before);
      const again = async () =>
        opts.up(served!.manifest).catch(async (error: unknown) => {
          throw error instanceof AppUpFailure ? await fail(error, [...problem.lines, ...since]) : error;
        });
      const value = up && !touched && current === served.manifest ? out.value : await again();

      return handOver(value, served, {
        problems: problem.lines,
        ...(since.length ? { tried: since } : {}),
        ...(diagnosis ? { diagnosis } : {}),
      });
    };
    if (repairs >= MAX_REPAIRS || (await opts.stopped?.())) return giveIn();

    repairs++;
    let answer: AgentAnswer;
    try {
      answer = await opts.ask(
        {
          current,
          ...(up ? { running: true } : { appName: out.failure.appName }),
          failure: up ? { error: out.problem!.evidence, logs: '' } : { error: out.failure.message, logs: out.failure.logs },
          tried: [...tried],
        },
        tryUp,
      );
    } catch (askError) {
      log.error(`preview pull request #${opts.prNumber}: el agente no pudo arreglar el manifiesto`, askError);
      tried.push(`No se pudo ajustar: ${firstLine((askError as Error).message)}`);
      return giveIn();
    }
    if ('diagnosis' in answer) {
      log.info(`preview pull request #${opts.prNumber}: el agente dice que no es del manifiesto (${answer.diagnosis})`);
      return giveIn(answer.diagnosis);
    }

    ({ text: manifest, reason } = answer);
    log.info(`preview pull request #${opts.prNumber}: el agente ajustó el manifiesto (${reason}), se vuelve a intentar`);
    tried.push(reason);
    untold = true;
  }
}

// The original failure, with what was tried, when something was, and the variables it lacks.
function giveUp(first: AppUpFailure, tried: string[]): Error {
  return tried.length || first.missing.length ? new ManifestRepairFailed(first.original.message, tried, first.missing) : first.original;
}

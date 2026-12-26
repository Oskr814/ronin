import { join } from 'node:path';
import { previewRunGroup, withRunGroup } from '@platform/agents/run-group.js';
import { markWorkshopApp } from '@platform/agents/workshop.js';
import { config } from '@platform/config/config.js';
import type { PreviewChange } from './change.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { appDown, appPause, appStateDir, appUp, checkoutAgent, removeAppCheckout } from '@domains/runtime/app.js';
import { appsTouched, parseAppManifest, publicUrl } from '@domains/runtime/manifest.js';
import { parsePortRange } from '../reservations.js';
import { checkPreview } from './check.js';
import { previewCheckout } from './checkout.js';
import { manifestDraft } from './draft.js';
import { prepareData, saveData, seedOnlyData } from './data.js';
import { legacyPreviewDirFor } from './dirs.js';
import { makeRoom } from './room.js';
import { NoManifestError, prFiles, previewManifest, previewPorts, resolvePreviewArgs, undeclaredAppFolders } from './manifest.js';
import { missingVars } from './missing-vars.js';
import { AppUpFailure, agentForManifest, failureLogs, upWithRepair } from './repair.js';
import { previewHost, servePort, unservePort } from './publish.js';
import { untouchedAppNote } from './replies.js';
import { deletePreview, markPrepared, patchPreview, previewManifestPath, readPreviewOf, recordTimings, reservations, writePreview } from './state.js';
import { measure } from './timings.js';
import { dropPreviewVars, readPreviewVars } from '@domains/runtime/preview-vars.js';
import type { AppSession } from '@domains/runtime/types.js';
import type { DataTimings, PreviewCheck, PreviewResult, PreviewState } from '../types.js';

// What the app printed, which may have the values of its variables (#1162):
// it goes once nobody is to read it.
async function dropLogs(dir: string): Promise<void> {
  const stateDir = await appStateDir(dir);
  const names = await host()
    .fs.readdir(stateDir)
    .catch(() => [] as string[]);

  for (const name of names) if (name.endsWith('.log')) await host().fs.rm(join(stateDir, name), { force: true });
}

// Unpublishes and takes down the app of the preview in `dir`, its data
// too, keeping the checkout. Never throws, like appDown.
async function takeDown(dir: string, state: Pick<PreviewState, 'published' | 'ports' | 'status'> | null): Promise<void> {
  if (state?.status !== 'paused') for (const port of state?.published?.map((p) => p.public) ?? state?.ports ?? []) await unservePort(port);
  await appDown(dir);
  await dropLogs(dir);
  await reservations().releasePorts(dir);
  await reservations().releaseSlots(dir);
  await host().fs.rm(await previewManifestPath(dir), { force: true });
}

// A preview from before the workshop (#898, part 4): its checkout of its
// own goes with its app. Its state was a preview.json next to the app's.
export async function takeDownLegacy(prNumber: number): Promise<boolean> {
  const dir = legacyPreviewDirFor(prNumber);
  if (!(await host().fs.exists(dir))) return false;

  const file = join(await appStateDir(dir), 'preview.json');
  const old = await host()
    .fs.readFile(file, 'utf8')
    .then(
      (text) => JSON.parse(text) as PreviewState,
      () => null,
    );
  await takeDown(dir, old ? { ...old, status: 'up' } : null);
  await host().fs.rm(file, { force: true });
  await removeAppCheckout(dir, 'stopPreview');

  return true;
}

// Where each try at bringing the app up is told (platform/commands/store.ts's stages).
export interface PreviewStages {
  start(text: string): Promise<void>;
  end(error?: string): Promise<void>;
}

// `startedAt`: when the preview came up, for a rebuild that an update fell
// back to: the TTL keeps counting from there. The result is handed over as
// soon as the app is up (#898, part 5): the data comes after, in
// `pendingData`, which the caller awaits once it has given the URL.
export async function startPreview(
  prNumber: number,
  pr: PreviewChange,
  args?: string,
  opts: { startedAt?: string; origin?: 'tablero'; stages?: PreviewStages } = {},
): Promise<PreviewResult> {
  const began = new Date();
  // All its agents are one run on the dashboard: the preview (run-group.ts).
  const group = previewRunGroup(prNumber, began);
  const { publicHost, publicScheme } = await previewHost();
  const existing = await readPreviewOf(prNumber);
  if (existing) await takeDown(existing.dir, existing);
  await takeDownLegacy(prNumber);

  // The workshop's commit: the PR's head, or, while a run works in it,
  // where the run has it.
  const { dir, sha, moved } = await previewCheckout(prNumber, pr);
  const at = moved ? { ...pr, headSha: sha } : pr;
  // None at all: ronin's agent writes the first one (repair.ts).
  let missing: NoManifestError | undefined;
  const initial = await previewManifest(at).catch((error: unknown) => {
    if (!(error instanceof NoManifestError)) throw error;
    missing = error;

    return null;
  });
  const files = await prFiles(at);
  const as = await checkoutAgent(dir);
  const { vars, version } = await readPreviewVars(prNumber);

  const owner = { dir, prNumber };
  const range = parsePortRange(config.previewPortRange);
  const publicPort = () => reservations().allocatePort(range, owner);
  let tries = 0;
  let asking = false;
  // Which app, from a manifest, and up with it. A failure on a step is the
  // manifest's to fix: its ports go back for the next try.
  const bringUp = async (manifest: string) => {
    // The ones of a try before this one, whose app was up.
    await reservations().releasePorts(dir);
    const { apps } = parseAppManifest(manifest);
    const touched = appsTouched(apps, files);
    const chosen = resolvePreviewArgs(args, Object.keys(apps), touched, await undeclaredAppFolders(dir, apps));
    // Only when there's a diff to go by: a PR whose files can't be compared
    // says nothing about which app it is.
    const note = chosen.implicit && files.length > 0 ? untouchedAppNote(chosen.appName, apps[chosen.appName].path) : undefined;
    try {
      const session = await appUp(dir, chosen.appName, {
        instance: `pr-${prNumber}`,
        publicHost,
        publicScheme,
        publicPort,
        manifest,
        snapshotCommit: sha,
        vars,
        ...(as ? { as } : {}),
      });

      return { session, ...chosen, note };
    } catch (error) {
      await reservations().releasePorts(dir);
      const logs = await failureLogs(dir, vars);
      await dropLogs(dir);
      throw new AppUpFailure(error as Error, chosen.appName, logs, missingVars(`${(error as Error).message}\n${logs}`));
    }
  };

  // Each try, told as it goes: it ends once the app is up and checked, or with why not.
  const bringUpTold = async (manifest: string) => {
    if (asking) return bringUp(manifest);

    await opts.stages?.start(
      tries++ ? 'Levantando la aplicación con el manifiesto ajustado.' : `Levantando la aplicación con el código de \`${sha.slice(0, 7)}\`.`,
    );
    try {
      return await bringUp(manifest);
    } catch (error) {
      await opts.stages?.end((error as Error).message.split('\n')[0].slice(0, 300));
      throw error;
    }
  };

  // The ports it goes out on, the page's first.
  const publish = async (session: AppSession) => {
    const locals = previewPorts(session);
    const publicPorts = (session.ctx.publicPorts ??= {});
    for (const local of locals) publicPorts[String(local)] ??= await publicPort();

    return { published: locals.map((local) => ({ public: publicPorts[String(local)], local })), url: publicUrl(locals[0], session.ctx) };
  };
  let checkMs: number | undefined;
  const check = ({ session }: { session: AppSession }) =>
    measure(
      async () => {
        const { url } = await publish(session);
        return checkPreview(prNumber, session, url, vars);
      },
      (ms) => (checkMs = ms),
    );
  const checkTold = async (value: { session: AppSession }) => {
    const found = await check(value);
    if (!asking) await opts.stages?.end(found?.lines[0]);

    return found;
  };

  // The app runs from the workshop from here on: the tick's sweep leaves it
  // alone while it builds, which takes minutes, not only once it's up. A PR
  // whose branch isn't ronin's has no open head in the sweep to keep it.
  await markWorkshopApp(dir, true);
  const askForManifest = agentForManifest({ prNumber, dir, branch: pr.branch, confined: Boolean(as) });
  let up: Awaited<ReturnType<typeof bringUp>>;
  let manifest: string;
  let learned: string | undefined;
  let problem: PreviewCheck | undefined;
  try {
    // Past the limits, the oldest up is paused: this one never waits for it.
    await makeRoom(prNumber);
    // appUp tears down what it started if it fails.
    ({
      value: up,
      manifest,
      learned,
      problem,
    } = await upWithRepair({
      prNumber,
      manifest: initial,
      ...(missing ? { missing } : {}),
      up: bringUpTold,
      check: checkTold,
      // The agent's own tries are in its transcript, not told apart.
      ask: async (request, tryUp) => {
        asking = true;
        try {
          return await withRunGroup(group, () => askForManifest(request, tryUp));
        } finally {
          asking = false;
        }
      },
      draft: manifestDraft(dir),
      stopped: async () => !(await host().fs.exists(dir)),
    }));
  } catch (error) {
    await appDown(dir);
    await reservations().releasePorts(dir);
    await deletePreview(prNumber);
    await markWorkshopApp(dir, false);
    throw error;
  }
  // Already over, unless its check couldn't run or it's the first manifest again (repair.ts).
  await opts.stages?.end();
  const { session, appName, instruction, note } = up;

  // When the base seed is enough, the data goes with the URL: no agent.
  const seeded = config.previewPrepareData ? seedOnlyData(at.body, instruction) : null;
  let result: PreviewResult;
  try {
    const { published, url } = await publish(session);
    // Written before publishing, so a failure halfway still knows which
    // ports to unpublish.
    const state: PreviewState = {
      prNumber,
      status: 'up',
      dir,
      appName,
      sha,
      url,
      published,
      startedAt: opts.startedAt ?? new Date().toISOString(),
      ...(args?.trim() ? { args: args.trim() } : {}),
      ...(instruction ? { instruction } : {}),
      ...(version ? { varsVersion: version } : {}),
      ...(config.previewPrepareData && !seeded ? { preparing: true } : {}),
      ...(seeded ? { data: seeded } : {}),
      ...(problem ? { check: { ...problem, sha } } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
      // Until the worker says who asked this time (worker.ts, handOver).
      ...(existing?.by ? { by: existing.by } : {}),
      users: session.app.users.map(({ role, username, password }) => ({ role, username, password })),
      timings: {
        kind: 'start',
        at: began.toISOString(),
        steps: session.steps ?? [],
        ...(checkMs !== undefined ? { checkMs } : {}),
        urlMs: Date.now() - began.getTime(),
      },
    };
    await writePreview(state);
    await host().fs.writeFile(await previewManifestPath(dir), manifest);
    for (const p of published) await servePort(p.public, p.local);
    log.info(`preview pull request #${prNumber}: ${appName} arriba en ${url}`);
    result = {
      appName,
      sha,
      url,
      users: session.app.users,
      ...(note ? { note } : {}),
      ...(seeded ? { data: seeded } : {}),
      ...(learned ? { learned } : {}),
      ...(problem ? { check: problem } : {}),
    };
  } catch (error) {
    await takeDown(dir, await readPreviewOf(prNumber));
    await deletePreview(prNumber);
    await markWorkshopApp(dir, false);
    throw error;
  }
  if (!config.previewPrepareData) {
    await recordTimings(prNumber, {}, true);

    return result;
  }
  if (seeded) {
    await saveData(session, seeded).catch((error) => log.error(`preview pull request #${prNumber}: no se pudieron guardar los datos`, error));
    await recordTimings(prNumber, { dataMs: Date.now() - began.getTime() }, true);

    return result;
  }

  const pendingData = async () => {
    const timings: DataTimings = {};
    const data = await withRunGroup(group, () => prepareData({ prNumber, pr: at, session, timings, ...(instruction ? { instruction } : {}) }));
    await markPrepared(prNumber, data);
    await recordTimings(prNumber, { ...timings, dataMs: Date.now() - began.getTime() }, true);

    return data;
  };

  return { ...result, pendingData };
}

// The result with its data in it, for a caller that hands both over at
// once (an update that had to rebuild).
export async function withData(result: PreviewResult): Promise<PreviewResult> {
  if (!result.pendingData) return result;

  const { pendingData, ...rest } = result;
  return { ...rest, data: await pendingData() };
}

// Stops the PR's preview and keeps its data (#898, part 4): its time ran
// out, another took its place, or ronin restarted under it. Unpublished,
// its ports stay its own, for the same URL when it comes back. False when
// it wasn't up. The caller holds the preview's lock.
export async function pausePreview(prNumber: number, why: NonNullable<PreviewState['pausedBy']>): Promise<boolean> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'up') return false;

  for (const p of state.published ?? []) await unservePort(p.public);
  await appPause(state.dir);
  await patchPreview(prNumber, { status: 'paused', pausedAt: new Date().toISOString(), pausedBy: why }, ['liveProxy', 'held', 'preparing']);
  log.info(`preview pull request #${prNumber}: pausada (${why})`);

  return true;
}

// Unpublishes, stops and deletes the PR's preview, its data too; the
// workshop stays, for the PR's runs. Its variables go first, whatever
// happens to the rest. False when there was none.
export async function stopPreview(prNumber: number): Promise<boolean> {
  await dropPreviewVars(prNumber);
  const legacy = await takeDownLegacy(prNumber);
  const state = await readPreviewOf(prNumber);
  if (!state) return legacy;

  await takeDown(state.dir, state);
  await deletePreview(prNumber);
  await markWorkshopApp(state.dir, false);
  log.info(`preview pull request #${prNumber}: bajada`);

  return true;
}

import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { appStateDir } from '@domains/product-app/runtime.js';
import { PreviewReservations } from '../reservations.js';
import { previewDirFor, previewDirs, previewPrFromDirName, previewWorkerBusy } from './dirs.js';
import { personal, servePort, unservePort } from './publish.js';
import type { PreviewState, PreviewData, PreviewPublication } from '../types.js';

export const reservations = (): PreviewReservations => new PreviewReservations(config.previewReservationsDir);

// Per repo, not per app: a repo with several apps still runs at most
// PREVIEW_MAX_PER_REPO previews, whichever apps they are.
export function slotKey(): string {
  return activeRepo()
    .productRepo.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
}

// Next to the app's own state (appStateDir): out of the checkout when it is
// the agent's.
export async function previewStatePath(dir: string): Promise<string> {
  return join(await appStateDir(dir), 'preview.json');
}

// Where the PR's preview was asked from, for its updates (worker.ts).
export async function previewOrigin(prNumber: number): Promise<PreviewState['origin']> {
  return (await readPreviewState(previewDirFor(prNumber)))?.origin;
}

// The PR's preview, if it's up: what the tablero shows in its Preview tab (#518).
export function readPreviewOf(prNumber: number): Promise<PreviewState | null> {
  return readPreviewState(previewDirFor(prNumber));
}

export async function readPreviewState(dir: string): Promise<PreviewState | null> {
  try {
    return JSON.parse(await host().fs.readFile(await previewStatePath(dir), 'utf8')) as PreviewState;
  } catch {
    return null;
  }
}

export async function writePreviewState(dir: string, state: PreviewState): Promise<void> {
  await host().fs.writeFile(await previewStatePath(dir), JSON.stringify(state, null, 2));
}

// The ronin.app.json the preview was brought up with, as text: an update
// can only run steps again if the manifest is still the same one.
export async function previewManifestPath(dir: string): Promise<string> {
  return join(await appStateDir(dir), 'preview-manifest.json');
}

// The data is ready (or couldn't be): the preview is, and its state keeps
// what was prepared, for the tablero.
export async function markPrepared(dir: string, data?: PreviewData): Promise<void> {
  const state = await readPreviewState(dir);
  if (!state || (!state.preparing && !data)) return;
  delete state.preparing;
  if (data) state.data = data;
  await host()
    .fs.writeFile(await previewStatePath(dir), JSON.stringify(state, null, 2))
    .catch((error) => log.error('preview: no se pudo marcar los datos como listos', error));
}

// The active repo's previews that are up, as their state files say — for
// the dashboard (#65). Whether each one still answers isn't checked here.
export async function listPreviewStates(): Promise<PreviewState[]> {
  let entries: string[];
  try {
    entries = await host().fs.readdir(activeRepo().worktreeBasePath);
  } catch {
    return [];
  }
  const states: PreviewState[] = [];
  for (const name of entries) {
    const pr = previewPrFromDirName(name);
    if (pr === null) continue;
    const state = await readPreviewState(previewDirFor(pr));
    if (!state) continue;
    // A worker that died mid-preparation (or mid-update) never cleared it:
    // nothing is preparing anymore.
    if ((state.preparing || state.updating) && !(await previewWorkerBusy(pr))) {
      delete state.preparing;
      delete state.updating;
    }
    states.push(state);
  }
  return states;
}

// The active repo's previews' ports, as their states say: what the local
// publisher opens in personal mode (#596).
export async function publishedPreviewPorts(): Promise<PreviewPublication[]> {
  const all: PreviewPublication[] = [];
  for (const pr of await previewDirs()) {
    const state = await readPreviewState(previewDirFor(pr));
    all.push(...(state?.published ?? []).map((p, i) => (i === 0 && state?.liveProxy ? { public: p.public, local: state.liveProxy } : p)));
  }
  return all;
}

// A live session (#752) puts its proxy in front of the preview's app, and
// takes it away when it ends (null): the first public port, the app's own
// URL, points at the proxy; the rest stay as they are. On the tailnet,
// `tailscale serve` is pointed again; in personal mode the local publisher
// follows the state.
export async function pointPreviewAt(prNumber: number, proxyPort: number | null): Promise<void> {
  const dir = previewDirFor(prNumber);
  const state = await readPreviewState(dir);
  const main = state?.published?.[0];
  if (!state || !main) throw new Error(`la preview del pull request #${prNumber} no está publicada`);
  const { liveProxy: _, ...rest } = state;
  await writePreviewState(dir, proxyPort ? { ...rest, liveProxy: proxyPort } : rest);
  if (personal()) return;
  await unservePort(main.public);
  await servePort(main.public, proxyPort ?? main.local);
}

// The time a live session was open doesn't count toward the preview's TTL.
export async function pausePreviewTtl(prNumber: number, ms: number): Promise<void> {
  const dir = previewDirFor(prNumber);
  const state = await readPreviewState(dir);
  if (!state?.startedAt || !(ms > 0)) return;
  await writePreviewState(dir, { ...state, startedAt: new Date(Date.parse(state.startedAt) + ms).toISOString() });
}

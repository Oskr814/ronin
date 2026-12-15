import { join } from 'node:path';
import { sql } from 'kysely';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { appStateDir } from '@domains/runtime/app.js';
import { PreviewReservations } from '../reservations.js';
import { previewWorkerBusy } from './dirs.js';
import { personal, servePort, unservePort } from './publish.js';
import { timingsLine } from './timings.js';
import type { PreviewState, PreviewData, PreviewPublication, PreviewTimings } from '../types.js';

// A PR's preview, up or paused (#898, part 4), in pr_previews: one row per
// PR while it has one, its PreviewState as it is. The limits count the rows
// up (limits.ts); the tablero reads them.

export const reservations = (): PreviewReservations => new PreviewReservations(config.previewReservationsDir);

const repo = () => activeRepo().productRepo;
const toState = (row: { state: unknown; status: string; dir: string }) =>
  ({ ...(row.state as PreviewState), status: row.status, dir: row.dir }) as PreviewState;

// The PR's preview, up or paused: what the tablero shows in its Preview tab (#518).
export async function readPreviewOf(prNumber: number): Promise<PreviewState | null> {
  const row = await getDb()
    .selectFrom('pr_previews')
    .select(['state', 'status', 'dir'])
    .where('repo', '=', repo())
    .where('pr', '=', prNumber)
    .executeTakeFirst();

  return row ? toState(row) : null;
}

export async function writePreview(state: PreviewState): Promise<void> {
  const values = { status: state.status, dir: state.dir, state: JSON.stringify(state), changed_at: sql<string>`now()` };
  await getDb()
    .insertInto('pr_previews')
    .values({ repo: repo(), pr: state.prNumber, ...values })
    .onConflict((oc) => oc.columns(['repo', 'pr']).doUpdateSet(values))
    .execute();
}

// Changes some of its fields, if it still has one.
export async function patchPreview(prNumber: number, patch: Partial<PreviewState>, drop: Array<keyof PreviewState> = []): Promise<PreviewState | null> {
  const state = await readPreviewOf(prNumber);
  if (!state) return null;

  const next = { ...state, ...patch };
  for (const key of drop) delete next[key];
  await writePreview(next);

  return next;
}

export async function deletePreview(prNumber: number): Promise<void> {
  await getDb().deleteFrom('pr_previews').where('repo', '=', repo()).where('pr', '=', prNumber).execute();
}

// Where the PR's preview was asked from, for its updates (worker.ts).
export async function previewOrigin(prNumber: number): Promise<PreviewState['origin']> {
  return (await readPreviewOf(prNumber))?.origin;
}

// The ronin.app.json the preview was brought up with, as text: an update
// can only run steps again if the manifest is still the same one. Next to
// the app's own state, out of the checkout.
export async function previewManifestPath(dir: string): Promise<string> {
  return join(await appStateDir(dir), 'preview-manifest.json');
}

// The data is ready (or couldn't be): the preview is, and its state keeps
// what was prepared, for the tablero.
export async function markPrepared(prNumber: number, data?: PreviewData): Promise<void> {
  await patchPreview(prNumber, data ? { data } : {}, ['preparing']).catch((error) => log.error('preview: no se pudo marcar los datos como listos', error));
}

// Adds `patch` to the timings of the preview's last bring-up, resume or
// update, if it still has them; `done`: nothing else comes, so the log
// tells them in one line. Never throws: a timing is never worth failing a
// preview for.
export async function recordTimings(prNumber: number, patch: Partial<PreviewTimings>, done = false): Promise<void> {
  try {
    const timings = (await readPreviewOf(prNumber))?.timings;
    if (!timings) return;

    const next = { ...timings, ...patch };
    await patchPreview(prNumber, { timings: next });
    if (done) log.info(`preview pull request #${prNumber}: ${timingsLine(next)}`);
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudieron guardar sus tiempos`, error);
  }
}

// The active repo's previews, up or paused — for the dashboard (#65).
// Whether each one still answers isn't checked here.
export async function listPreviewStates(): Promise<PreviewState[]> {
  const rows = await getDb().selectFrom('pr_previews').select(['state', 'status', 'dir']).where('repo', '=', repo()).orderBy('pr').execute();
  const states: PreviewState[] = [];
  for (const row of rows) {
    const state = toState(row);
    // A worker that died mid-preparation never cleared it: nothing is
    // preparing anymore.
    if (state.preparing && !(await previewWorkerBusy(state.prNumber))) delete state.preparing;
    states.push(state);
  }

  return states;
}

// The active repo's previews' ports, the ones up: what the local publisher
// opens in personal mode (#596).
export async function publishedPreviewPorts(): Promise<PreviewPublication[]> {
  const all: PreviewPublication[] = [];
  for (const state of await listPreviewStates()) {
    if (state.status !== 'up') continue;

    all.push(...(state.published ?? []).map((p, i) => (i === 0 && state.liveProxy ? { public: p.public, local: state.liveProxy } : p)));
  }

  return all;
}

// The preview's chat (#752, #898) puts its proxy in front of the preview's
// app, and takes it away when it ends (null): the first public port, the app's own
// URL, points at the proxy; the rest stay as they are. On the tailnet,
// `tailscale serve` is pointed again; in personal mode the local publisher
// follows the state.
export async function pointPreviewAt(prNumber: number, proxyPort: number | null): Promise<void> {
  const state = await readPreviewOf(prNumber);
  const main = state?.published?.[0];
  if (!state || state.status !== 'up' || !main) throw new Error(`la preview del pull request #${prNumber} no está publicada`);

  await patchPreview(prNumber, proxyPort ? { liveProxy: proxyPort } : {}, proxyPort ? [] : ['liveProxy']);
  if (personal()) return;

  await unservePort(main.public);
  await servePort(main.public, proxyPort ?? main.local);
}

// The time a live session was open doesn't count toward the preview's TTL.
export async function pausePreviewTtl(prNumber: number, ms: number): Promise<void> {
  const state = await readPreviewOf(prNumber);
  if (!state?.startedAt || !(ms > 0)) return;

  await patchPreview(prNumber, { startedAt: new Date(Date.parse(state.startedAt) + ms).toISOString() });
}

// Someone is using the preview, asking for changes in its chat (#898, part
// 6c): its TTL counts again from now.
export async function keepPreviewUp(prNumber: number, now = new Date()): Promise<void> {
  const state = await readPreviewOf(prNumber);
  if (state?.status !== 'up' || (state.startedAt && Date.parse(state.startedAt) >= now.getTime())) return;

  await patchPreview(prNumber, { startedAt: now.toISOString() });
}

// Whether `dir` still exists: a workshop the disk's limit took goes with its preview.
export const checkoutThere = (dir: string) => host().fs.exists(dir);

import { connect } from 'node:net';
import { join, normalize } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import {
  appDown,
  appRerun,
  appStateDir,
  appUp,
  checkoutAgent,
  isAgentCheckout as isAgentClone,
  removeAppCheckout,
  stepLabel,
  type AppSession,
} from '../product-app/index.js';
import { appStack } from '../product-app/services.js';
import {
  APP_MANIFEST_FILE,
  appsTouched,
  parseAppManifest,
  publicizeTemplate,
  publicPortsIn,
  publicUrl,
  stepsToRerun,
  type AppDefinition,
  type AppStep,
  type AppUser,
  type TemplateContext,
} from '../product-app/index.js';
import { fetchPrHead, leasedCloneAt } from '@platform/git/worktree.js';
import { agentUsersOn, asAgent, checkoutLease, type AgentUser } from '@platform/agents/agent-user.js';
import { commentOnSpecPr, listOpenPrHeads, type CommentKind, type PrHead } from '@platform/github/github.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { previewTask, type PreviewTask } from './prompts.js';
import { parseSeedCatalog, readSeedCatalog, saveSeedCatalog, seedCatalogPath } from './seed-catalog.js';
import { HELP_FOOTER_MARKER } from '../commands/index.js';
import { config } from '@platform/config/config.js';
import { launchWorker } from '@platform/workers/worker-launch.js';
import { parsePortRange, PreviewReservations } from './reservations.js';
import { log } from '@platform/logger.js';
import { previewRunGroup, withRunGroup } from '@platform/agents/run-group.js';
import { worktreeLock } from '@platform/workers/worktree-lock.js';
import { knowledgeForRun, parseLearned, saveLearned, type KnowledgeForRun } from '../knowledge/knowledge.js';
import { host } from '@platform/host/host.js';
import { install } from '@platform/config/reach.js';

// `/preview [app]` on a PR: ronin brings the app up from the PR's head, with
// its seeds (and the base's ronin.app.json unless the PR changes it), in a worktree of its own, and publishes it on the tailnet with
// `tailscale serve` so whoever asked can try it from their own machine. In
// personal mode (#596), on the dev's own 127.0.0.1 instead, through
// local-publisher.ts. It
// lives until the PR merges or closes (sweepPreviews, on the tick that
// event wakes up), until `/preview stop`, or until PREVIEW_TTL_MINUTES after
// it came up. See docs/DESIGN.md §12.

// `update` moves a preview that's up to its PR's new head (updatePreview):
// nobody asked for it in a comment, so it answers on the PR.
export type PreviewWorkerRequest =
  | {
      repo: string;
      prNumber: number;
      action: 'up' | 'stop';
      // What followed the command: an app and/or what the data should look
      // like — see resolvePreviewArgs.
      args?: string;
      // The /preview comment, to answer in its own place; or the command
      // asked from the tablero (#446), to answer there.
      comment?: { id: number; kind: CommentKind };
      command?: string;
    }
  | { repo: string; prNumber: number; action: 'update' };

export function launchPreviewWorker(request: PreviewWorkerRequest): void {
  const pid = launchWorker('domains/previews/worker', request);
  log.info(`preview: worker lanzado para el pull request #${request.prNumber} (${request.action}, ${pid ? `pid ${pid}` : 'en la cola del runner'})`);
}

// Its own directory name, so neither sweepOrphanedWorktrees (ronin-<n>-…)
// nor exploration (app-<name>) ever touches it.
const PREVIEW_DIR_RE = /^preview-pr-(\d+)$/;

export function previewDirFor(prNumber: number): string {
  return join(activeRepo().worktreeBasePath, `preview-pr-${prNumber}`);
}

export function previewPrFromDirName(name: string): number | null {
  const match = name.match(PREVIEW_DIR_RE);
  return match ? Number(match[1]) : null;
}

// One worker per PR at a time: a second /preview while the first is still
// installing would fight it over the same worktree and stack.
const lock = (prNumber: number) => worktreeLock(`preview-pr-${prNumber}`);

export function previewWorkerBusy(prNumber: number): Promise<boolean> {
  return lock(prNumber).busy();
}

export function acquirePreviewLock(prNumber: number): Promise<boolean> {
  return lock(prNumber).acquire();
}

export function releasePreviewLock(prNumber: number): Promise<void> {
  return lock(prNumber).release();
}

// --- tailscale ---

// Previews go on a Tailscale node of their own, reached through its socket
// (TAILSCALE_PREVIEWS_SOCKET): not on the dashboard's host, so a preview —
// a PR's code — never gets the dashboard's cookies, nor sets any for it.
// Without one, the machine's node, as before, with a warning once.
let warnedSharedNode = false;
export function previewTailscaleArgs(args: string[]): string[] {
  const socket = config.previewsTailscaleSocket;
  if (socket) return [`--socket=${socket}`, ...args];
  if (!warnedSharedNode) {
    warnedSharedNode = true;
    log.info(
      'preview: sin TAILSCALE_PREVIEWS_SOCKET, las previews se publican en el mismo nodo de Tailscale que el tablero; es la opción menos segura (ver la guía de Docker)',
    );
  }
  return args;
}

const tailscale = (args: string[]) => host().exec('tailscale', previewTailscaleArgs(args));

// The previews node's MagicDNS name (e.g. <host>-previews.<tailnet>.ts.net),
// the host every preview URL is served on.
export async function tailnetHost(): Promise<string> {
  let stdout: string;
  try {
    ({ stdout } = await tailscale(['status', '--json']));
  } catch (error) {
    throw new Error(
      `no pude leer el estado de tailscale ${config.previewsTailscaleSocket ? 'del nodo de las previews' : 'en el runner'}: ${(error as Error).message.split('\n')[0]}`,
    );
  }
  const name = String(JSON.parse(stdout).Self?.DNSName ?? '').replace(/\.$/, '');
  if (!name)
    throw new Error(
      `tailscale no devolvió el nombre ${config.previewsTailscaleSocket ? 'del nodo de las previews' : 'de este host'}: ¿está conectado a la tailnet?`,
    );
  return name;
}

// HTTPS on a port of the preview range (PREVIEW_PORT_RANGE), proxied to the
// one the app listens on in loopback. The previews node is what a tailnet
// policy opens to someone outside, so they reach previews and nothing else.
// Tailnet only — never `funnel`.
//
// In personal mode (#596) there's no tailnet: ronin's own process publishes
// the port (local-publisher.ts) once the preview's state names it, and this
// waits until it does. Taking it down is the state going: the publisher
// closes the port by itself.
export async function servePort(publicPort: number, localPort: number): Promise<void> {
  if (personal()) {
    await waitForLocalPublish(publicPort);
    return;
  }
  await tailscale(['serve', '--bg', `--https=${publicPort}`, `http://127.0.0.1:${localPort}`]);
}

export async function unservePort(port: number): Promise<void> {
  if (personal()) return;
  await tailscale(['serve', `--https=${port}`, 'off']).catch((error) => log.error(`preview: 'tailscale serve --https=${port} off' falló`, error));
}

// Previews on this machine (#596, #617), not on the tailnet.
const personal = () => install().previews === 'local';

// Where a preview's URLs point: the previews node's name over HTTPS, or, in
// personal mode, the dev's own machine over http. There, on a host of its
// own: browsers take any *.localhost to the machine and as a secure context
// (most apps in development work as on https), and the dashboard's session
// cookie, which has no Domain, never goes to it, whichever of its hosts the
// dev entered it by (ronin.localhost, localhost or 127.0.0.1). Cookies don't
// tell ports apart: on `localhost` the PR's code would get it.
export const LOCAL_PREVIEW_HOST = 'preview.localhost';

async function previewHost(): Promise<{ publicHost: string; publicScheme: 'http' | 'https' }> {
  if (personal()) return { publicHost: LOCAL_PREVIEW_HOST, publicScheme: 'http' };
  return { publicHost: await tailnetHost(), publicScheme: 'https' };
}

export const LOCAL_PUBLISH_TIMEOUT_MS = 15_000;

// Until something listens on `port` here: the publisher, a pass or two
// after the state was written.
export async function waitForLocalPublish(port: number, timeoutMs = LOCAL_PUBLISH_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await listening(port))) {
    if (Date.now() >= deadline)
      throw new Error(`ronin no pudo abrir el puerto ${port} en este equipo: puede que otro programa lo esté usando (el rango es PREVIEW_PORT_RANGE)`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

// --- the preview itself ---

export interface PreviewState {
  prNumber: number;
  appName: string;
  sha: string;
  url: string;
  published?: Array<{ public: number; local: number }>;
  // Before the preview range: published on the local port itself.
  ports?: number[];
  // When it came up (ISO), what PREVIEW_TTL_MINUTES counts from. A state
  // from before the TTL has none: the sweep stamps it on first sight.
  startedAt?: string;
  // Up, but prepare-preview-data is still making the data the PR's test
  // steps need: the dashboard says so instead of offering a URL that would
  // be tried without them. Cleared once the data is done (or failed).
  preparing?: boolean;
  // What followed /preview, so a full rebuild during an update (see
  // updatePreview) prepares the same data again; and the part of it that
  // describes the data, for completing it on an update in place.
  args?: string;
  instruction?: string;
  // Moving to a new commit of the PR right now (updatePreview).
  updating?: boolean;
  // When it last moved to a new commit (ISO). startedAt doesn't change:
  // the TTL counts from the first boot.
  updatedAt?: string;
  // Asked from the tablero (#446): its updates are told there, not on the PR.
  origin?: 'tablero';
  // Who to log in as and what was prepared to try the PR with (#518): the
  // tablero shows them in the item's Preview tab. `data` is what the latest
  // preparation left: an update's added to the first's.
  users?: PreviewUser[];
  data?: PreviewData;
  // While a live session is open (#752): the port of its proxy, which the
  // preview's first public port points at instead of the app.
  liveProxy?: number;
}

export type PreviewUser = Pick<AppUser, 'role' | 'username' | 'password'>;

const reservations = (): PreviewReservations => new PreviewReservations(config.previewReservationsDir);

// Per repo, not per app: a repo with several apps still runs at most
// PREVIEW_MAX_PER_REPO previews, whichever apps they are.
function slotKey(): string {
  return activeRepo()
    .productRepo.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
}

// Next to the app's own state (appStateDir): out of the checkout when it is
// the agent's.
async function previewStatePath(dir: string): Promise<string> {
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

async function readPreviewState(dir: string): Promise<PreviewState | null> {
  try {
    return JSON.parse(await host().fs.readFile(await previewStatePath(dir), 'utf8')) as PreviewState;
  } catch {
    return null;
  }
}

async function writePreviewState(dir: string, state: PreviewState): Promise<void> {
  await host().fs.writeFile(await previewStatePath(dir), JSON.stringify(state, null, 2));
}

// The ronin.app.json the preview was brought up with, as text: an update
// can only run steps again if the manifest is still the same one.
async function previewManifestPath(dir: string): Promise<string> {
  return join(await appStateDir(dir), 'preview-manifest.json');
}

// Read the way appUp renders them: a `start` step's env goes through
// publicizeTemplate.
function stepTemplates(step: AppStep): string[] {
  if ('run' in step) return [step.run, ...Object.values(step.env ?? {})];
  if ('start' in step) return [step.start, ...Object.values(step.env ?? {}).map(publicizeTemplate)];
  if ('wait' in step) return [step.wait];
  return [];
}

// What has to be on the tailnet for the app to work from another machine:
// the page itself (baseUrl's port) first, then every port the app hands to
// the browser — a loopback URL in a `start` step's env (the API an SPA
// calls), or anything the manifest marks `{{public.…}}` explicitly.
export function previewPorts(session: Pick<AppSession, 'app' | 'ctx' | 'baseUrl'>): number[] {
  const basePort = Number(new URL(session.baseUrl).port);
  if (!basePort) throw new Error(`el baseUrl de la aplicación (${session.baseUrl}) no tiene un puerto explícito`);
  const declared = session.app.steps.flatMap(stepTemplates).flatMap((t) => publicPortsIn(t, session.ctx));
  return [...new Set([basePort, ...declared])];
}

// Which ronin.app.json brings the preview up: the PR's own when the PR
// changes it, and otherwise its base's. A PR branched before a fix to the
// manifest (Contoso/contoso#367, from before ALLOWED_DEV_ORIGINS) would
// otherwise bring the app up broken, and ronin never brings its own PRs up
// to date with their base.
export function chooseManifest(changedByPr: boolean, base: string | null, head: string | null): { raw: string; from: 'pr' | 'base' } | null {
  if (changedByPr && head !== null) return { raw: head, from: 'pr' };
  if (base !== null) return { raw: base, from: 'base' };
  return head !== null ? { raw: head, from: 'pr' } : null;
}

// From the shared repo, by commit, like every git ronin runs about the PR:
// never from the checkout, which the agent can write (#257).
async function previewManifest(pr: Pick<PrHead, 'baseRefName' | 'headRefOid'>): Promise<string> {
  const repo = activeRepo().productRepoPath;
  await host().exec('git', ['fetch', 'origin', pr.baseRefName], { cwd: repo });
  const baseRef = `origin/${pr.baseRefName}`;
  const mergeBase = (await host().exec('git', ['merge-base', baseRef, pr.headRefOid], { cwd: repo })).stdout.trim();
  // Exit code 1 means there's a difference.
  const changedByPr = await host()
    .exec('git', ['diff', '--quiet', mergeBase, pr.headRefOid, '--', APP_MANIFEST_FILE], { cwd: repo })
    .then(
      () => false,
      () => true,
    );
  const show = (ref: string) =>
    host()
      .exec('git', ['show', `${ref}:${APP_MANIFEST_FILE}`], { cwd: repo, maxBuffer: 10 * 1024 * 1024 })
      .then(
        ({ stdout }) => stdout,
        () => null,
      );
  const base = await show(baseRef);
  const head = await show(pr.headRefOid);
  const chosen = chooseManifest(changedByPr, base, head);
  if (!chosen) throw new Error(`ni este pull request ni \`${pr.baseRefName}\` tienen un ${APP_MANIFEST_FILE}: no sé cómo levantar la aplicación`);
  log.info(`preview: ${APP_MANIFEST_FILE} ${chosen.from === 'pr' ? 'del pull request' : `de ${pr.baseRefName}`}`);
  return chosen.raw;
}

// What the PR changes against its base (previewManifest already fetched it),
// to tell which app it's about. Nothing when it can't be compared: then the
// app has to be named.
async function prFiles(pr: Pick<PrHead, 'baseRefName' | 'headRefOid'>): Promise<string[]> {
  try {
    const mergeBase = (
      await host().exec('git', ['merge-base', `origin/${pr.baseRefName}`, pr.headRefOid], { cwd: activeRepo().productRepoPath })
    ).stdout.trim();
    return await changedFiles(mergeBase, pr.headRefOid);
  } catch {
    return [];
  }
}

// `/preview backoffice un cliente con 40 catálogos`, `/preview un cliente
// con 40 catálogos` and `/preview` all work: the first word is the app only
// when the manifest has an app by that name; otherwise it's the manifest's
// only app, or the only one the PR touches (`touched`), and everything is the
// instruction for the data.
//
// `undeclared`: folders next to the manifest's apps that it doesn't declare
// (apps/backoffice beside apps/webapp). Text that names one is asking for an
// app ronin can't bring up, so it stops instead of bringing up another one.
// Naming a declared app first still goes through, for when the word was
// about the data. `implicit`: the manifest's only app, picked without the PR
// or the text saying so.
export function resolvePreviewArgs(
  args: string | undefined,
  appNames: string[],
  touched: string[] = [],
  undeclared: string[] = [],
): { appName: string; instruction?: string; implicit?: true } {
  const text = (args ?? '').trim();
  const first = text.split(/\s+/)[0];
  const named = appNames.find((name) => name.toLowerCase() === first.toLowerCase());
  if (named) {
    const instruction = text.slice(first.length).trim();
    return instruction ? { appName: named, instruction } : { appName: named };
  }

  const words = new Set(text.toLowerCase().split(/[^\p{L}\p{N}_-]+/u));
  const missing = undeclared.find((folder) => words.has(folder.toLowerCase()));
  if (missing) {
    throw new Error(
      `el ${APP_MANIFEST_FILE} no declara la aplicación «${missing}» (solo ${appNames.join(', ')}), así que no se puede levantar: hay que agregarla al manifiesto. Si «${missing}» era parte de lo que hay que preparar, pide \`/preview ${appNames[0]} <qué preparar>\``,
    );
  }

  const only = appNames.length === 1 ? appNames[0] : touched.length === 1 ? touched[0] : null;
  if (!only) {
    const which = touched.length > 1 ? `y este pull request toca ${touched.join(' y ')}` : 'y este pull request no toca la carpeta de ninguna';
    throw new Error(`hay varias aplicaciones en ${APP_MANIFEST_FILE} (${appNames.join(', ')}) ${which}: pide \`/preview <app>\``);
  }

  const implicit = appNames.length === 1 && !touched.includes(only) ? { implicit: true as const } : {};
  return text ? { appName: only, instruction: text, ...implicit } : { appName: only, ...implicit };
}

// The folders next to the manifest's apps (the other entries of apps/, when
// the manifest declares apps/webapp) that no app of the manifest lives in.
export async function undeclaredAppFolders(dir: string, apps: Record<string, { path: string }>): Promise<string[]> {
  const folders = Object.values(apps).map((app) =>
    normalize(app.path)
      .replace(/^\.\/?/, '')
      .replace(/\/+$/, ''),
  );
  const declared = new Set([...folders.map((folder) => folder.split('/').pop() ?? ''), ...Object.keys(apps)].map((name) => name.toLowerCase()));
  const parents = [...new Set(folders.filter((folder) => folder.includes('/')).map((folder) => folder.slice(0, folder.lastIndexOf('/'))))];
  const found: string[] = [];
  for (const parent of parents) {
    const entries = await host()
      .fs.readdir(join(dir, parent), { withFileTypes: true })
      .catch(() => []);
    for (const entry of entries) if (entry.isDirectory() && !declared.has(entry.name.toLowerCase())) found.push(entry.name);
  }

  return found;
}

async function isLiveWorktree(dir: string): Promise<boolean> {
  if (!(await host().fs.exists(dir))) return false;
  return host()
    .exec('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir })
    .then(
      ({ stdout }) => stdout.trim() === 'true',
      () => false,
    );
}

// In the image, the preview's checkout is a clone of a user of its own
// (#257), leased for as long as the checkout lives: the app's code runs as
// that user, and the preview's agents too, sealed. ronin runs no git in it
// — what it needs about the PR's commits it asks the shared repo — and
// moving it to another commit is that user's git. Outside the image (no
// agent users), ronin's own worktree, as before.
// The checkout at `sha`, as is: what a run on it changed in the code goes.
// The ignored files (node_modules) stay.
async function resetCheckout(dir: string, sha: string, user: AgentUser | null, clean = false): Promise<void> {
  // What the app's containers wrote in the agent's clone is root's: back to
  // the agent, or its git can't move or clean it.
  if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir]);
  const git = (args: string[]) => host().exec('git', args, user ? asAgent(user, { cwd: dir }) : { cwd: dir });
  await git(['checkout', '--detach', '--force', sha]);
  if (clean) await git(['clean', '-fd']);
}

// Detached at the PR's head SHA, fetched through refs/pull/<n>/head like an
// external review's worktree. A live one is reused (its node_modules make a
// second /preview much faster) and moved to the new head — unless it is
// ronin's worktree and there are agent users now, or a clone no lease has:
// it goes, and a new clone takes its place.
async function ensurePreviewWorktree(prNumber: number, sha: string): Promise<string> {
  const dir = previewDirFor(prNumber);
  const repo = activeRepo().productRepoPath;
  const agents = agentUsersOn();
  await fetchPrHead(prNumber, sha);
  const user = agents && (await isAgentClone(dir)) ? await checkoutLease(dir) : null;
  if (user || (!agents && (await isLiveWorktree(dir)))) {
    await resetCheckout(dir, sha, user);
    return dir;
  }
  if (await host().fs.exists(dir)) await removeAppCheckout(dir, 'ensurePreviewWorktree');
  await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
  if (agents) {
    await leasedCloneAt(dir, sha, `preview pull request #${prNumber}`);
    return dir;
  }
  await host().exec('git', ['worktree', 'add', '--detach', dir, sha], { cwd: repo });
  return dir;
}

// Unpublishes and stops whatever preview `dir` has up, keeping the worktree.
// Never throws, like appDown.
async function takeDownPreviewApp(dir: string): Promise<void> {
  const state = await readPreviewState(dir);
  const published = state?.published?.map((p) => p.public) ?? state?.ports ?? [];
  for (const port of published) await unservePort(port);
  await appDown(dir);
  await reservations().releasePorts(dir);
  await host().fs.rm(await previewStatePath(dir), { force: true });
  await host().fs.rm(await previewManifestPath(dir), { force: true });
}

// What prepare-preview-data left ready, or why it couldn't run — the preview
// is delivered either way. `base`: the seeded records to try the PR with,
// when the agent found the base seed enough and prepared nothing.
export type PreviewData = { preparado: string[]; noPreparado: string[]; base?: string[] } | { error: string };

export interface PreviewResult {
  appName: string;
  sha: string;
  url: string;
  users: AppUser[];
  // Why this app, when the PR doesn't change it — see untouchedAppNote.
  note?: string;
  data?: PreviewData;
}

// What preview-data-delta answers: whether the new commits need more data.
export function parseDataDecision(raw: string): { completar: boolean; motivo: string } {
  const json = raw.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error(`la respuesta no tiene JSON: ${raw.trim().slice(0, 120)}`);
  const parsed = JSON.parse(json) as { completar?: unknown; motivo?: unknown };
  if (typeof parsed.completar !== 'boolean') throw new Error(`la respuesta no dice si completar: ${json.slice(0, 120)}`);
  return { completar: parsed.completar, motivo: typeof parsed.motivo === 'string' ? parsed.motivo.trim() : '' };
}

// `usar`: when the base seed was already enough, the records to try the PR
// with — nothing was prepared.
export function parsePreviewData(raw: string): { preparado: string[]; noPreparado: string[]; base?: string[] } {
  const parsed = JSON.parse(raw) as { preparado?: unknown; noPreparado?: unknown; usar?: unknown };
  const base = stringLines(parsed.usar);
  return { preparado: stringLines(parsed.preparado), noPreparado: stringLines(parsed.noPreparado), ...(base.length ? { base } : {}) };
}

const parseJsonObject = (raw: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

// The app's bitácora for a preview's run, when its previews use it (#437):
// the index, and in `dir` the detail.
async function knowledgeForPreview(appName: string, dir?: string): Promise<{ knowledge?: KnowledgeForRun }> {
  const knowledge = await knowledgeForRun(appName, dir, 'previews');
  return knowledge ? { knowledge } : {};
}

const stringLines = (value: unknown) =>
  Array.isArray(value) ? value.filter((l): l is string => typeof l === 'string' && l.trim() !== '').map((l) => l.trim()) : [];

// A preview agent's own output directory: sealed (#257), it writes only
// there, and ronin takes what it needs from it — the files it keeps go next
// to the app's state — before removing it.
async function withOutputDir<T>(prNumber: number, kind: string, run: (dir: string) => Promise<T>): Promise<T> {
  const dir = join(activeRepo().worktreeBasePath, 'preview-out', `pr-${prNumber}-${kind}-${Date.now()}`);
  await host().fs.mkdir(dir, { recursive: true });
  try {
    return await run(dir);
  } finally {
    await host()
      .fs.rm(dir, { recursive: true, force: true })
      .catch(() => {});
  }
}

// The app's stack for app.exec. What a container writes in the checkout
// goes back to the agent's user, when the checkout is its own.
async function previewStack(dir: string) {
  return appStack(dir, await checkoutAgent(dir));
}

function describeServices(ctx: TemplateContext): string {
  const compose = Object.entries(ctx.ports).flatMap(([service, byTarget]) =>
    Object.entries(byTarget).map(([target, port]) => `- ${service}:${target} → http://127.0.0.1:${port}`),
  );
  const named = Object.entries(ctx.port).map(([name, port]) => `- ${name} → http://127.0.0.1:${port}`);
  return [...compose, ...named].join('\n');
}

// What the base seed has, from the catalog for its hash, written now — by
// an agent, before anything else touches the database — when there's none
// yet: that preview takes longer once, and every later one with the same
// seeds starts from it (seed-catalog.ts). Null when it couldn't be written:
// the data is prepared as without a catalog.
async function seedCatalog(prNumber: number, sha: string, session: AppSession): Promise<string | null> {
  try {
    const path = await seedCatalogPath(sha, session.appName, session.app);
    const existing = await readSeedCatalog(path);
    if (existing) {
      log.info(`preview pull request #${prNumber}: catálogo de seeds ${path}`);
      return existing;
    }
    const app = await previewStack(session.dir);
    const catalog = await withOutputDir(prNumber, 'catalog', async (out) => {
      const outputPath = join(out, 'seed-catalog.yaml');
      await runAgentTask(
        previewTask({
          type: 'preview-seed-catalog',
          prNumber,
          appName: session.appName,
          appPath: session.app.path,
          checkoutDir: session.dir,
          outputPath,
          baseUrl: session.baseUrl,
          services: describeServices(session.ctx),
          app,
          users: session.app.users,
        }),
      );
      return parseSeedCatalog(await host().fs.readFile(outputPath, 'utf8'));
    });
    await saveSeedCatalog(
      path,
      catalog,
      `${activeRepo().productRepo} · ${session.appName}: lo que traen los seeds base.\nLo escribió ronin en la preview del pull request #${prNumber} (${sha.slice(0, 7)}), ${new Date().toISOString()}.`,
    );
    log.info(`preview pull request #${prNumber}: catálogo de seeds nuevo en ${path}`);
    return catalog;
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo leer ni escribir el catálogo de seeds`, error);
    return null;
  }
}

// After the app is up with its base seeds: with the catalog of those seeds,
// an agent reads the PR (its testing steps, its diff) and whatever the
// requester asked for, and leaves the data that exercises the change, or
// says the base seed is already enough — see prompts.ts. Never fails the
// preview: an app without the extra data is still worth handing over.
//
// `since`: the preview already had data and moved to newer commits — the
// agent gets only their diff and what was there, adds what they need, and
// writes to a file of its own so the earlier one stays until it's merged
// (see completeData).
async function prepareData(opts: {
  prNumber: number;
  pr: Pick<PrHead, 'title' | 'body' | 'baseRefName' | 'headRefOid'>;
  session: AppSession;
  instruction?: string;
  since?: { from: string; previous: { preparado: string[]; noPreparado: string[] } };
}): Promise<PreviewData> {
  const { prNumber, pr, session, since } = opts;
  const dir = session.dir;
  const repo = activeRepo().productRepoPath;
  try {
    let mergeBase: string;
    if (since) {
      mergeBase = since.from;
    } else {
      await host().exec('git', ['fetch', 'origin', pr.baseRefName], { cwd: repo });
      mergeBase = (await host().exec('git', ['merge-base', `origin/${pr.baseRefName}`, pr.headRefOid], { cwd: repo })).stdout.trim();
    }
    const stat = (await host().exec('git', ['diff', '--stat', mergeBase, pr.headRefOid], { cwd: repo })).stdout.trim();
    const about = {
      prNumber,
      checkoutDir: dir,
      title: pr.title,
      // The cheat sheet ronin appends to its own PRs says nothing about the data.
      body: pr.body.split(HELP_FOOTER_MARKER)[0],
      ...(opts.instruction ? { instruction: opts.instruction } : {}),
      diff: { mergeBase, stat },
    };
    // On an update the database is no longer the base seed's, and the delta
    // already decided the data needs completing.
    // No triage first (it said "enough" once in 18 previews, for ~17 s each):
    // the agent that prepares the data says so itself, and prepares nothing.
    const catalog = since ? null : await seedCatalog(prNumber, pr.headRefOid, session);
    const app = await previewStack(dir);
    const raw = await withOutputDir(prNumber, 'data', async (out) => {
      const outputPath = join(out, 'preview-data.json');
      await runAgentTask(
        previewTask({
          type: 'prepare-preview-data',
          ...about,
          appName: session.appName,
          appPath: session.app.path,
          outputPath,
          ...(catalog ? { catalog } : {}),
          ...(since ? { previous: since.previous } : {}),
          ...(await knowledgeForPreview(session.appName, out)),
          baseUrl: session.baseUrl,
          services: describeServices(session.ctx),
          app,
          users: session.app.users,
        }),
      );
      return host().fs.readFile(outputPath, 'utf8');
    });
    const data = parsePreviewData(raw);
    // What it learned of the app, on the PR's head (#437).
    await saveLearned(session.appName, parseLearned(parseJsonObject(raw)?.bitacora), { commit: pr.headRefOid, use: 'previews' });
    // What a later update builds on (completeData): the first preparation's
    // as it came; an update's, merged there.
    if (!since) await host().fs.writeFile(join(session.stateDir, 'preview-data.json'), JSON.stringify(data, null, 2));
    return data;
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudieron preparar los datos`, error);
    return { error: (error as Error).message.split('\n')[0].slice(0, 300) };
  } finally {
    // The agent is told never to touch the code, and the dev server is
    // serving it: make sure of it. Ignored files (node_modules, .ronin-app)
    // stay.
    await resetCheckout(dir, pr.headRefOid, await checkoutAgent(dir), true).catch((error) =>
      log.error(`preview pull request #${prNumber}: no se pudo limpiar el checkout`, error),
    );
  }
}

// `startedAt`: when the preview first came up, for a rebuild that an update
// fell back to — the TTL keeps counting from there.
export async function startPreview(prNumber: number, pr: PrHead, args?: string, opts: { startedAt?: string; origin?: 'tablero' } = {}): Promise<PreviewResult> {
  const { publicHost, publicScheme } = await previewHost();
  const sha = pr.headRefOid;
  const existing = previewDirFor(prNumber);
  if (await host().fs.exists(existing)) await takeDownPreviewApp(existing);
  const dir = await ensurePreviewWorktree(prNumber, sha);
  const manifest = await previewManifest(pr);
  const { apps } = parseAppManifest(manifest);
  const files = await prFiles(pr);
  const touched = appsTouched(apps, files);
  const { appName, instruction, implicit } = resolvePreviewArgs(args, Object.keys(apps), touched, await undeclaredAppFolders(dir, apps));
  // Only when there's a diff to go by: a PR whose files can't be compared
  // says nothing about which app it is.
  const note = implicit && files.length > 0 ? untouchedAppNote(appName, apps[appName].path) : undefined;
  // Checked before anything starts: a preview is a whole stack, and this
  // host runs a handful at most. A second /preview on the same PR keeps its
  // slot.
  const owner = { dir, prNumber };
  const slot = await reservations().acquireSlot(slotKey(), config.previewMaxPerRepo, owner);
  if (!slot.ok) {
    // Nothing of this PR is running: don't leave its checkout behind until
    // the PR closes.
    await removeAppCheckout(dir, 'startPreview');
    const holders = slot.holders.map((n) => `#${n}`).join(', ');
    const max = config.previewMaxPerRepo;
    throw new Error(
      `ya hay ${max} ${max === 1 ? 'preview activa' : 'previews activas'} en este repositorio (${holders}). Se puede bajar una con \`/preview stop\` en su pull request, o esperar a que se mergee o se cierre`,
    );
  }
  const range = parsePortRange(config.previewPortRange);
  const publicPort = () => reservations().allocatePort(range, owner);
  let session: AppSession;
  try {
    // appUp tears down what it started if it fails.
    const as = await checkoutAgent(dir);
    session = await appUp(dir, appName, { instance: `pr-${prNumber}`, publicHost, publicScheme, publicPort, manifest, ...(as ? { as } : {}) });
  } catch (error) {
    await reservations().releasePorts(dir);
    await reservations().releaseSlots(dir);
    throw error;
  }
  let result: PreviewResult;
  try {
    const locals = previewPorts(session);
    const publicPorts = (session.ctx.publicPorts ??= {});
    for (const local of locals) publicPorts[String(local)] ??= await publicPort();
    const published = locals.map((local) => ({ public: publicPorts[String(local)], local }));
    const url = publicUrl(locals[0], session.ctx);
    // Written before publishing, so a failure halfway still knows which
    // ports to unpublish.
    const state: PreviewState = {
      prNumber,
      appName,
      sha,
      url,
      published,
      startedAt: opts.startedAt ?? new Date().toISOString(),
      ...(args?.trim() ? { args: args.trim() } : {}),
      ...(instruction ? { instruction } : {}),
      ...(config.previewPrepareData ? { preparing: true } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
      users: session.app.users.map(({ role, username, password }) => ({ role, username, password })),
    };
    await writePreviewState(dir, state);
    await host().fs.writeFile(await previewManifestPath(dir), manifest);
    for (const p of published) await servePort(p.public, p.local);
    log.info(`preview pull request #${prNumber}: ${appName} arriba en ${url}`);
    result = { appName, sha, url, users: session.app.users, ...(note ? { note } : {}) };
  } catch (error) {
    await takeDownPreviewApp(dir);
    await reservations().releaseSlots(dir);
    throw error;
  }
  if (!config.previewPrepareData) return result;
  // Its agents are one run on the dashboard: the preview (run-group.ts).
  const data = await withRunGroup(previewRunGroup(prNumber), () => prepareData({ prNumber, pr, session, ...(instruction ? { instruction } : {}) }));
  await markPrepared(dir, data);
  return { ...result, data };
}

// After an in-place update, on top of the data an earlier run left: a cheap
// model reads the new commits and decides whether they change what has to
// be tried (preview-data-delta), and only then prepare-preview-data adds
// what they need, on their diff alone. Nothing when the earlier
// preparation left nothing to build on (it failed, or never ran) — a
// /preview brings everything back. Never fails the update.
async function completeData(opts: {
  prNumber: number;
  pr: Pick<PrHead, 'title' | 'body' | 'baseRefName' | 'headRefOid'>;
  session: AppSession;
  from: string;
  instruction?: string;
}): Promise<{ data: PreviewData } | { kept: string } | null> {
  const { prNumber, pr, session, from, instruction } = opts;
  const dataPath = join(session.stateDir, 'preview-data.json');
  const previous = await host()
    .fs.readFile(dataPath, 'utf8')
    .then(parsePreviewData, () => null);
  if (!previous) return null;
  let decision: { completar: boolean; motivo: string };
  try {
    const stat = (await host().exec('git', ['diff', '--stat', from, pr.headRefOid], { cwd: activeRepo().productRepoPath })).stdout.trim();
    const knowledge = await knowledgeForPreview(session.appName);
    decision = parseDataDecision(
      await withOutputDir(prNumber, 'delta', (outputDir) =>
        runAgentTask(
          previewTask({
            type: 'preview-data-delta',
            prNumber,
            checkoutDir: session.dir,
            outputDir,
            title: pr.title,
            body: pr.body.split(HELP_FOOTER_MARKER)[0],
            ...(instruction ? { instruction } : {}),
            diff: { from, stat },
            previous,
            ...knowledge,
          }),
        ),
      ),
    );
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo decidir si los commits nuevos necesitan más datos, quedan los que había`, error);
    return null;
  }
  log.info(`preview pull request #${prNumber}: ${decision.completar ? 'completando los datos' : 'los datos siguen sirviendo'} (${decision.motivo})`);
  if (!decision.completar) return { kept: decision.motivo };
  const state = await readPreviewState(session.dir);
  if (state) await writePreviewState(session.dir, { ...state, preparing: true });
  const data = await prepareData({ prNumber, pr, session, since: { from, previous }, ...(instruction ? { instruction } : {}) });
  // What the next update builds on: everything left ready so far, and what
  // is still missing as of now.
  const merged = 'error' in data ? null : { preparado: [...previous.preparado, ...data.preparado], noPreparado: data.noPreparado };
  if (merged) {
    await host()
      .fs.writeFile(dataPath, JSON.stringify(merged, null, 2))
      .catch((error) => log.error(`preview pull request #${prNumber}: no se pudieron guardar los datos completados`, error));
  }
  // The tab shows all of what's ready; a failed completion keeps the earlier.
  await markPrepared(session.dir, merged ?? undefined);
  return { data };
}

// The data is ready (or couldn't be): the preview is, and its state keeps
// what was prepared, for the tablero.
async function markPrepared(dir: string, data?: PreviewData): Promise<void> {
  const state = await readPreviewState(dir);
  if (!state || (!state.preparing && !data)) return;
  delete state.preparing;
  if (data) state.data = data;
  await host()
    .fs.writeFile(await previewStatePath(dir), JSON.stringify(state, null, 2))
    .catch((error) => log.error('preview: no se pudo marcar los datos como listos', error));
}

// --- moving to a new commit ---

export type PreviewUpdate =
  // Already on the PR's head: nothing to do.
  | { kind: 'current' }
  // Same app, same stack, ports and data; `rerun` names the manifest steps
  // that ran again (none when the dev servers took the change on their own).
  // `data`: what was added for the new commits; `dataKept`: why what was
  // there still covers them (see completeData).
  | { kind: 'in-place'; from: string; sha: string; url: string; rerun: string[]; data?: PreviewData; dataKept?: string }
  // Brought up from scratch, like /preview, because of `reason`.
  | { kind: 'rebuilt'; from: string; reason: string; result: PreviewResult };

// The files that changed between two commits, as repo paths. A force-push
// still diffs fine as long as the old commit is still in the repo: it was
// the preview's own checkout.
async function changedFiles(from: string, to: string): Promise<string[]> {
  const { stdout } = await host().exec('git', ['diff', '--name-only', from, to], { cwd: activeRepo().productRepoPath, maxBuffer: 10 * 1024 * 1024 });
  return stdout.split('\n').filter(Boolean);
}

// Moves the checkout to the PR's head and works out which steps have to
// run again on the app that's up, or why it can't be done in place: the
// manifest the preview would use now isn't the one it came up with (the
// PR's or its base's, §12), a compose file of the app changed (appUp
// rendered it once, at boot), or no step of the app declares `rerunOn`
// (see domains/product-app/manifest.ts's stepsToRerun).
export async function planInPlaceUpdate(
  prNumber: number,
  state: Pick<PreviewState, 'sha' | 'appName'>,
  pr: Pick<PrHead, 'baseRefName' | 'headRefOid'>,
): Promise<{ app: AppDefinition; steps: AppStep[] } | { reason: string }> {
  const dir = previewDirFor(prNumber);
  await fetchPrHead(prNumber, pr.headRefOid);
  let changed: string[];
  try {
    changed = await changedFiles(state.sha, pr.headRefOid);
  } catch {
    return { reason: `no pude comparar \`${state.sha.slice(0, 7)}\` con \`${pr.headRefOid.slice(0, 7)}\`` };
  }
  await resetCheckout(dir, pr.headRefOid, await checkoutAgent(dir));
  const manifest = await previewManifest(pr);
  const used = await host()
    .fs.readFile(await previewManifestPath(dir), 'utf8')
    .catch(() => null);
  if (used === null) return { reason: `no sé con qué ${APP_MANIFEST_FILE} se levantó` };
  if (manifest !== used) return { reason: `cambió el ${APP_MANIFEST_FILE}` };
  const app = parseAppManifest(manifest).apps[state.appName];
  if (!app) return { reason: `el ${APP_MANIFEST_FILE} ya no define la aplicación "${state.appName}"` };
  if (app.compose?.files.some((file) => changed.includes(normalize(file)))) return { reason: 'cambió el compose de la aplicación' };
  const steps = stepsToRerun(app, changed);
  if (!steps) return { reason: `ningún paso del ${APP_MANIFEST_FILE} dice cuándo volver a correr (\`rerunOn\`)` };
  return { app, steps };
}

// A new commit on a PR whose preview is up (pull_request.synchronize, or
// the sweep noticing it): the preview moves to it in place when it can —
// the dev servers recompile on their own, and only the steps the change
// touches run again — and is brought up from scratch otherwise, or when a
// step fails. Null when the PR has no preview up.
export async function updatePreview(prNumber: number, pr: PrHead): Promise<PreviewUpdate | null> {
  const dir = previewDirFor(prNumber);
  const state = await readPreviewState(dir);
  if (!state) return null;
  const from = state.sha;
  if (from === pr.headRefOid) return { kind: 'current' };
  await writePreviewState(dir, { ...state, updating: true });
  const rebuild = async (reason: string): Promise<PreviewUpdate> => {
    log.info(`preview pull request #${prNumber}: reconstruyéndola de cero en ${pr.headRefOid.slice(0, 7)} (${reason})`);
    const result = await startPreview(prNumber, pr, state.args, {
      ...(state.startedAt ? { startedAt: state.startedAt } : {}),
      ...(state.origin ? { origin: state.origin } : {}),
    });
    return { kind: 'rebuilt', from, reason, result };
  };
  let plan: Awaited<ReturnType<typeof planInPlaceUpdate>>;
  try {
    plan = await planInPlaceUpdate(prNumber, state, pr);
  } catch (error) {
    return rebuild((error as Error).message.split('\n')[0].slice(0, 200));
  }
  if ('reason' in plan) return rebuild(plan.reason);
  let session: AppSession;
  try {
    session = await appRerun(dir, plan.app, plan.steps);
  } catch (error) {
    log.error(`preview pull request #${prNumber}: la actualización en el lugar falló`, error);
    return rebuild((error as Error).message.split('\n')[0].slice(0, 200));
  }
  const { updating: _, ...rest } = (await readPreviewState(dir)) ?? state;
  await writePreviewState(dir, { ...rest, sha: pr.headRefOid, updatedAt: new Date().toISOString() });
  log.info(`preview pull request #${prNumber}: actualizada en el lugar a ${pr.headRefOid.slice(0, 7)}`);
  const update: PreviewUpdate = { kind: 'in-place', from, sha: pr.headRefOid, url: state.url, rerun: plan.steps.map(stepLabel) };
  if (!config.previewPrepareData) return update;
  const completed = await withRunGroup(previewRunGroup(prNumber), () =>
    completeData({ prNumber, pr, session, from, ...(state.instruction ? { instruction: state.instruction } : {}) }),
  );
  if (!completed) return update;
  return 'data' in completed ? { ...update, data: completed.data } : { ...update, dataKept: completed.kept };
}

// Unpublishes, stops and deletes the PR's preview. False when there was none.
export async function stopPreview(prNumber: number): Promise<boolean> {
  const dir = previewDirFor(prNumber);
  if (!(await host().fs.exists(dir))) return false;
  await takeDownPreviewApp(dir);
  await reservations().releaseSlots(dir);
  await removeAppCheckout(dir, 'stopPreview');
  log.info(`preview pull request #${prNumber}: bajada y worktree borrado`);
  return true;
}

// A preview lives as long as its PR: once it's merged or closed, its app,
// its tailnet ports and its worktree go. Runs every tick, and a merge starts
// an event handler that runs it (pull_request closed — see
// apps/api/webhooks/events.ts), so it goes right after.
// Costs nothing when there are no previews: the PR list is only read if
// there's a preview worktree on disk. A preview whose worker is still running
// waits for the next tick.
//
// A preview follows its PR: a new commit (ronin applying a requested
// change, or anyone's push) launches its update — see updatePreview. The
// pull_request.synchronize event does it right away
// (launchPreviewUpdates); the sweep catches whatever that missed.
//
// Nor does it hold a stack forever on an open PR: PREVIEW_TTL_MINUTES after
// it came up it goes, and the PR is told `/preview` brings it back.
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

// A port of the preview range published to one the app listens on.
export interface PreviewPublication {
  public: number;
  local: number;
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

// At boot in personal mode (#596): the active repo's previews that a state
// still names went down with the container that ran their apps. They go
// like a /preview stop, so their slot, ports and services free up.
export async function stopLeftoverPreviews(): Promise<void> {
  for (const pr of await previewDirs()) {
    if (!(await readPreviewState(previewDirFor(pr)))) continue;
    log.info(`preview pull request #${pr}: su aplicación no sigue arriba tras reiniciar ronin, bajándola`);
    await stopPreview(pr);
  }
}

async function previewDirs(): Promise<number[]> {
  try {
    return (await host().fs.readdir(activeRepo().worktreeBasePath)).flatMap((name) => {
      const pr = previewPrFromDirName(name);
      return pr === null ? [] : [pr];
    });
  } catch {
    return [];
  }
}

export async function sweepPreviews(now: Date = new Date()): Promise<void> {
  let entries: string[];
  try {
    entries = await host().fs.readdir(activeRepo().worktreeBasePath);
  } catch {
    return;
  }
  const previews = entries.flatMap((name) => {
    const pr = previewPrFromDirName(name);
    return pr === null ? [] : [pr];
  });
  if (previews.length === 0) return;
  const heads = new Map((await listOpenPrHeads()).map((p) => [p.number, p.headRefOid]));
  for (const pr of previews) {
    if (await previewWorkerBusy(pr)) continue;
    const head = heads.get(pr);
    if (head === undefined) {
      log.info(`preview pull request #${pr}: el pull request ya no está abierto, bajando su preview`);
      await stopPreview(pr);
    } else if (!(await expireIfDue(pr, now))) {
      const state = await readPreviewState(previewDirFor(pr));
      if (state && state.sha !== head) {
        log.info(`preview pull request #${pr}: quedó atrás de ${head.slice(0, 7)}, actualizándola`);
        launchUpdate(pr);
      }
    }
  }
}

// True when it took the preview down.
async function expireIfDue(prNumber: number, now: Date): Promise<boolean> {
  const ttlMinutes = config.previewTtlMinutes;
  if (!(ttlMinutes > 0)) return false;
  const dir = previewDirFor(prNumber);
  const state = await readPreviewState(dir);
  if (!state) return false;
  const startedAt = state.startedAt ? Date.parse(state.startedAt) : NaN;
  if (Number.isNaN(startedAt)) {
    await host().fs.writeFile(await previewStatePath(dir), JSON.stringify({ ...state, startedAt: now.toISOString() }, null, 2));
    return false;
  }
  if (now.getTime() - startedAt < ttlMinutes * 60_000) return false;
  log.info(`preview pull request #${prNumber}: pasaron ${ttlMinutes} min desde que se levantó, bajándola`);
  await stopPreview(prNumber);
  // With the dev's own account (#596, #617) the PR is the dev's, and so is
  // the account: the preview's tab in the dashboard is where they see it went.
  if (install().ownAccount) return true;
  await commentOnSpecPr(prNumber, renderPreviewExpired(ttlMinutes, config.githubLogin)).catch((error) =>
    log.error(`preview pull request #${prNumber}: no se pudo avisar que venció`, error),
  );
  return true;
}

function launchUpdate(prNumber: number): void {
  try {
    launchPreviewWorker({ repo: activeRepo().productRepo, prNumber, action: 'update' });
  } catch (error) {
    log.error(`preview pull request #${prNumber}: no se pudo lanzar la actualización`, error);
  }
}

// New commits on `prs` (pull_request.synchronize — see
// apps/api/webhooks/handler.ts): each one with a preview up gets its
// update. The worker compares the SHA itself, so this reads nothing from
// GitHub. One whose worker is busy is skipped: an update reads the PR's
// head again before it ends, and a /preview still coming up is left to the
// sweep.
export async function launchPreviewUpdates(prs: number[]): Promise<void> {
  for (const pr of prs) {
    if (!(await readPreviewState(previewDirFor(pr))) || (await previewWorkerBusy(pr))) continue;
    log.info(`preview pull request #${pr}: commit nuevo, actualizándola`);
    launchUpdate(pr);
  }
}

// --- replies ---

export function describeTtl(minutes: number): string {
  if (minutes % 60 === 0) return minutes === 60 ? '1 hora' : `${minutes / 60} horas`;
  return minutes === 1 ? '1 minuto' : `${minutes} minutos`;
}

export function renderPreviewExpired(ttlMinutes: number, login: string): string {
  return `⌛ Bajé la preview de este pull request: llevaba ${describeTtl(ttlMinutes)} arriba. Pide \`@${login} /preview\` para levantarla de nuevo.`;
}

export function renderPreviewStarting(sha: string, withData: boolean): string {
  const data = withData ? ', y después preparo los datos para probar este pull request' : '';
  return `⏳ Levantando la aplicación con el código de \`${sha.slice(0, 7)}\` (dependencias, base y seeds${data}). Te aviso aquí cuando esté.`;
}

function renderData(data: PreviewData | undefined): string[] {
  if (!data) return [];
  if ('error' in data) return [`⚠️ No pude preparar los datos para probar el pull request (${data.error}): la aplicación tiene solo los seeds base.`, ''];
  if (data.preparado.length === 0 && data.noPreparado.length === 0) {
    const base = data.base ?? [];
    return ['No hizo falta preparar datos: se prueba con los seeds base.', ...(base.length > 0 ? ['', ...base.map((l) => `- ${l}`)] : []), ''];
  }
  return [
    ...(data.preparado.length > 0 ? ['**Datos para probarlo**', ...data.preparado.map((l) => `- ${l}`), ''] : []),
    ...(data.noPreparado.length > 0 ? ['**Lo que no pude preparar**', ...data.noPreparado.map((l) => `- ${l}`), ''] : []),
  ];
}

// The manifest's only app came up, but the PR changes nothing in its folder:
// a backend-only change shown through it is fine, a change to an app the
// manifest doesn't declare isn't, and only the person can tell.
export function untouchedAppNote(appName: string, path: string): string {
  const folder = normalize(path)
    .replace(/^\.\/?/, '')
    .replace(/\/+$/, '');
  return `Este pull request no cambia \`${folder}/\`: levanté \`${appName}\` porque es la única aplicación del ${APP_MANIFEST_FILE}. Si el cambio es de otra aplicación, hay que declararla en el manifiesto.`;
}

// What's seen when it's up (#678): the address and how long it lives in
// one line, what was prepared and the users to enter with. How to take it
// down, update it or ask for more data is in /help and the docs, not here
// every time.
export function renderPreviewReady(result: PreviewResult, login: string, ttlMinutes = 0): string {
  const lifetime = ttlMinutes > 0 ? `se baja sola en ${describeTtl(ttlMinutes)}` : 'se baja sola al mergear o cerrar el pull request';
  const where = personal() ? 'se abre en este equipo' : 'solo desde la tailnet';
  const stop = personal() ? '' : ` \`@${login} /preview stop\` la baja antes.`;
  const users = result.users.map((u) => `| ${u.role} | \`${u.username}\` | \`${u.password}\` |`);
  return [
    `🚀 Preview de \`${result.appName}\` lista: **${result.url}** (commit \`${result.sha.slice(0, 7)}\`, ${where}; ${lifetime}).${stop}`,
    '',
    ...(result.note ? [`⚠️ ${result.note}`, ''] : []),
    ...renderData(result.data),
    ...(users.length ? ['| Rol | Usuario | Contraseña |', '|---|---|---|', ...users] : []),
  ]
    .join('\n')
    .trim();
}

export function renderPreviewUpdated(update: Exclude<PreviewUpdate, { kind: 'current' }>): string {
  const commits = `\`${update.from.slice(0, 7)}\` → \`${(update.kind === 'in-place' ? update.sha : update.result.sha).slice(0, 7)}\``;
  if (update.kind === 'rebuilt') {
    return [
      `🔄 Actualicé la preview de este pull request (${commits}) levantándola de cero, porque ${update.reason}: **${update.result.url}**`,
      '',
      ...renderData(update.result.data),
    ]
      .join('\n')
      .trim();
  }
  const rerun =
    update.rerun.length > 0
      ? `Volví a correr: ${update.rerun.map((s) => `*${s}*`).join(', ')}.`
      : 'No hizo falta volver a correr ningún paso: los dev servers tomaron el cambio solos.';
  return [
    `🔄 Actualicé la preview de este pull request (${commits}), en la misma URL y con los mismos datos. ${rerun}`,
    ...(update.dataKept ? ['', `Los datos que ya había siguen sirviendo: ${update.dataKept}`] : []),
    ...(update.data ? ['', ...renderData(update.data)] : []),
  ]
    .join('\n')
    .trim();
}

export function renderPreviewUpdateFailed(error: Error): string {
  return renderPreviewFailed(error).replace('❌ No pude levantar la aplicación:', '❌ No pude actualizar la preview con el commit nuevo, y quedó abajo:');
}

export function renderPreviewFailed(error: Error): string {
  const [first, ...rest] = error.message.split('\n');
  const detail = rest.join('\n').trim();
  return [
    `❌ No pude levantar la aplicación: ${first.slice(0, 300)}`,
    ...(detail ? ['', '<details><summary>Últimas líneas del log</summary>', '', '```', detail.slice(-3000), '```', '</details>'] : []),
  ].join('\n');
}

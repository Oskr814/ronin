import type { ItemCommand, ItemDetail, ItemOrigin, ItemRun, ShownRun, Snapshot } from '@apps/dashboard/src/api.js';
import {
  DETAIL_EVERY_MS,
  type Item,
  queryClient,
  SNAPSHOT_KEY,
  detailKey,
  runsKey,
  commandsKey,
  originKey,
  runKey,
  type ReadRun,
  type ItemViewMode,
  S,
  changed,
} from './store.js';
import { Unauthorized, api, showLogin } from './api.js';
import { itemById, runsRead } from './items.js';
import { withSentReviews } from './review.js';
import { xplOfItem, xplRow0, itemPath, itemUrl } from './explorations.js';
import { select } from './navigation.js';

// ---------- reading
// What an item's page reads (hooks.ts), as queries: the page's own, the
// shell's when it opens the item and the sidebar's share them.

// The item's issue and PR from GitHub. The server caches them, so asking
// again only costs a call to GitHub once its copy is old.
async function readDetail(id: string): Promise<ItemDetail> {
  let d: ItemDetail;
  try {
    d = await api<ItemDetail>(`/api/items/${encodeURIComponent(id)}/detail`);
  } catch (error) {
    if (error instanceof Unauthorized) showLogin(error);
    throw error;
  }
  // One opened by its number takes its kind and title from GitHub, and
  // its repo from the model: a tracker's issue opened by a link was only
  // placed in one (knowItem).
  const extra = S.extra[id] as (Item & { url?: string }) | undefined;
  if (extra && d.repo) extra.repo = d.repo;

  const ref = (d as { ref?: { kind: 'issue' | 'pr' } }).ref;
  const doc = extra && (ref?.kind === 'pr' ? d.pr : d.issue);
  if (extra && doc) {
    Object.assign(extra, { kind: ref!.kind, title: doc.title, url: doc.url, status: doc.state === 'OPEN' ? 'open' : 'ok' });
    // Opened as an issue and it's a PR, or the other way round: its path.
    const path = itemPath(id);
    if (S.sel === id && location.pathname !== path && !path.startsWith('/exploraciones/')) history.replaceState(null, '', `${path}${location.search}`);
  }
  // Another tracker's work known by its key (a part's page, #1237): its title, for the tab and Volver.
  if (extra && !doc && d.work?.title) extra.title = d.work.title;
  return d;
}
export const detailQuery = (id: string) => ({ queryKey: detailKey(id), queryFn: () => readDetail(id), staleTime: DETAIL_EVERY_MS });

// Its runs of the last 14 days, newest first: read when it's opened and when
// a new one starts. Whoever was looking at an older run stays on it.
async function readRuns(id: string): Promise<ItemRun[]> {
  const before = runsRead(id);
  let runs: ItemRun[];
  try {
    let commands: ItemCommand[] | undefined;
    let origin: ItemOrigin | undefined;
    ({ runs, commands, origin } = await api<{ runs: ItemRun[]; commands?: ItemCommand[]; origin?: ItemOrigin }>(`/api/items/${encodeURIComponent(id)}`));
    queryClient.setQueryData(commandsKey(id), commands ?? []);
    queryClient.setQueryData(originKey(id), origin ?? null);
  } catch (error) {
    if (error instanceof Unauthorized) showLogin(error);
    throw error;
  }
  const index = S.runIdx[id] ?? 0;
  // With a transcript open, it's that run that stays, also the latest one.
  if (before && (index > 0 || S.view[id] === 'tx'))
    S.runIdx[id] = Math.max(
      0,
      runs.findIndex((run) => run.runId === before[index]?.runId),
    );
  if (S.pendingRun) {
    const at = runs.findIndex((run) => run.runId === S.pendingRun);
    // A run picked on Hoy's timeline opens as its transcript.
    if (at >= 0) {
      S.runIdx[id] = at;
      S.view[id] = 'tx';
      if (hasRunsTab(id)) S.doc[id] = 'corridas';
    }
    S.pendingRun = null;
  }
  return runs;
}
export const runsQuery = (id: string) => ({ queryKey: runsKey(id), queryFn: () => readRuns(id), staleTime: Infinity });

// A run, its steps without its start and its end.
async function readRun(runId: string): Promise<ReadRun> {
  try {
    const { summary, lines } = await api<{ summary: ShownRun['summary']; lines: ShownRun['lines'] }>(`/api/runs/${encodeURIComponent(runId)}`);
    return { runId, summary, lines: lines.filter((line) => line.type !== 'run_start' && line.type !== 'run_end'), from: lines.length };
  } catch (error) {
    if (error instanceof Unauthorized) showLogin(error);
    throw error;
  }
}
export const runQuery = (runId: string) => ({ queryKey: runKey(runId), queryFn: () => readRun(runId), staleTime: 0 });

// The run still going: its new lines as they're written, until it ends and
// the item's runs are read again. Returns how to stop.
export function follow(id: string, runId: string, from: number) {
  const stream = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream?from=${from}`);
  stream.onmessage = (event) => {
    const line = JSON.parse(event.data as string) as ShownRun['lines'][number];
    if (line.type === 'run_end') return;
    queryClient.setQueryData<ReadRun>(runKey(runId), (run) => run && { ...run, lines: [...run.lines, line] });
  };
  stream.addEventListener('end', () => {
    stream.close();
    void refresh()
      .then(() => loadRuns(id))
      .then(() => queryClient.invalidateQueries({ queryKey: runKey(runId) }));
  });
  stream.onerror = () => stream.close();
  return () => stream.close();
}

// Read now, whether or not a page shows them: on opening the item, on a
// new run, after writing on GitHub.
export async function loadDetail(id: string) {
  const item = itemById(id);
  if (!item || item.kind === 'other') return;
  await queryClient.fetchQuery({ ...detailQuery(id), staleTime: 0 }).catch(() => {});
}
export async function loadRuns(id: string) {
  await queryClient.fetchQuery({ ...runsQuery(id), staleTime: 0 }).catch(() => {});
}

// A release's entry has no tabs, and an exploration PR's Corridas are its
// app's: their runs are a view apart.
const hasRunsTab = (key: string) => itemById(key)?.kind !== 'other' && !xplOfItem(key);

// A run's transcript is inside the Corridas tab, where there's one.
export function showRun(key: string, index: number, view: ItemViewMode) {
  if (view === 'tx' && hasRunsTab(key)) showDoc(key, 'corridas');

  S.view[key] = view;
  S.runIdx[key] = index;
  changed();
}

// The tab chosen goes in the address (?tab=), so reloading the page or
// sharing the link opens it again (boot, followPath).
export function showDoc(key: string, tab: string) {
  S.view[key] = 'ficha';
  S.doc[key] = tab;
  if (S.sel === key) {
    const url = itemUrl(key);
    if (location.pathname + location.search !== url) history.replaceState(null, '', url);
  }
  changed();
}

// All of the item's runs: its Corridas tab (#1078), or a view apart (hasRunsTab).
export function showRuns(key: string) {
  const index = S.runIdx[key] ?? 0;
  if (!hasRunsTab(key)) return showRun(key, index, 'history');

  showDoc(key, 'corridas');
}

// The finding an exploration PR's Fichas shows (pages/item/Fichas.tsx), kept
// here for the address (?f=).
export function showFicha(key: string, ficha: string | null, open: boolean) {
  S.fichaOpen[key] = open;
  if (ficha === null) return;
  S.ficha[key] = ficha;
  const url = itemUrl(key);
  if (location.pathname + location.search !== url) history.replaceState(null, '', url);
}

// Something was written on GitHub from the page: the item is read again,
// and so is the snapshot.
// What's read again after writing on an item; done once both are back.
export function reread(key: string): Promise<void> {
  return Promise.all([loadDetail(key), refresh()]).then(() => {});
}

// The snapshot: the sidebar, the status bar, the items. Read every
// SNAPSHOT_EVERY_MS (the shell's query) and after what changes it.
export async function readSnapshot(): Promise<Snapshot> {
  let snap: Snapshot;
  try {
    snap = withSentReviews(await api<Snapshot>('/api/snapshot'));
  } catch (error) {
    if (error instanceof Unauthorized) showLogin(error);
    throw error;
  }
  // In the cache now, for what follows here to read it.
  queryClient.setQueryData(SNAPSHOT_KEY, snap);
  await followNewRun();
  changed();
  // An app's page with no PR goes on to it once ronin opens one.
  const xr = S.page === 'exploracion' && !S.sel && xplRow0(S.xpl.repo, S.xpl.app);
  if (xr && xr.pr) void select(xr.pr.id);
  return snap;
}

export async function refresh() {
  try {
    await queryClient.fetchQuery({ queryKey: SNAPSHOT_KEY, queryFn: readSnapshot, staleTime: 0 });
  } catch {
    // Said already (the login), or the next one will tell.
  }
}

// A new run on the open item: its list of runs is read again. Whoever was
// looking at the latest one moves on to the new one (and follows it live);
// whoever was looking at an older one stays on it.
async function followNewRun() {
  const item = itemById(S.sel);
  const known = S.sel ? runsRead(S.sel) : undefined;
  if (!item?.lastRun || !known || known.some((run) => run.runId === item.lastRun!.runId)) return;
  await loadRuns(item.id);
}

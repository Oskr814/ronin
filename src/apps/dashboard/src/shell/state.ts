import { QueryClient } from '@tanstack/react-query';
import type { ItemCommand, ItemDetail, ItemRun, ShownRun, Snapshot } from '../api.js';
import type { ExplorationListRow, ExplorationRow } from '@domains/explorations/board.js';
import { isMobile } from '../lib/format.js';
import { docOf as docShown, docTabsOf, hasPreviewTab, sameLogin } from '../lib/item.js';
import { md as markdown } from '../lib/md.js';
import { commonWords, wordsOf, type Words } from '../lib/words.js';
import type { Vocabulary } from '@platform/integrations/registry/vocabulary.js';

// The dashboard's shell (#65): what it has open, the routes, and what reads
// the API for the sidebar, the context column and an item's page. What it
// has open is plain state with a version: the shell's components redraw each
// time it changes (useShellVersion), and so do the pages that read it
// (hooks.ts). What it reads goes to TanStack Query's cache, which the pages
// read too: the snapshot, an item's detail and runs, the run shown, the
// explorations' list.

export const SNAPSHOT_EVERY_MS = 5000;
// An item's detail, read again this often while it's shown.
export const DETAIL_EVERY_MS = 30_000;
// The explorations' list: more often while their pages are open.
export const XPL_PAGE_EVERY_MS = 10_000;
export const XPL_EVERY_MS = 60_000;
const MIN = 60e3;

export type Item = Snapshot['items'][number];
// Métricas' tabs (#222, #234, #428), each at its own address.
export type MetricsTab = 'trabajo' | 'pedidos' | 'autonomia' | 'suscripcion';
const METRICS_PATH: Record<MetricsTab, string> = {
  trabajo: '/metricas',
  pedidos: '/metricas/pedidos',
  autonomia: '/metricas/autonomia',
  suscripcion: '/metricas/suscripcion',
};

export type Page = null | 'pedidos' | 'pedido' | 'reuniones' | 'reunion' | 'despliegues' | 'metricas' | 'exploraciones' | 'exploracion' | 'ajustes';
export interface NewIssue {
  repo: string;
  title: string;
  body: string;
  after: string;
  app: string;
  instruction: string;
  projectId: string;
  cycleId: string;
  tab: 'write' | 'preview';
  sending: boolean;
  error: string | null;
  // The dialog's own: sending it again (after an error) makes no second issue in another tracker.
  key: string;
}

// One cache for every page: going back to one shows what it had. The
// snapshot is in it too (SNAPSHOT_KEY).
export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
export const SNAPSHOT_KEY = ['snapshot'];
// An item's issue and PR from GitHub, its runs, a run with its lines (as
// they come while it goes), and what /api/explorations adds to the apps.
export const detailKey = (id: string) => ['item', id, 'detail'];
export const runsKey = (id: string) => ['item', id, 'runs'];
export const commandsKey = (id: string) => ['item', id, 'commands'];
export const runKey = (runId: string) => ['run', runId];
export const EXPLORATIONS_KEY = ['explorations'];
// `from`: how many lines the run had when it was read, where its stream starts.
export type ReadRun = ShownRun & { from: number };
// What an item's page shows: its page, a run's transcript or its runs' history (#363).
export type ItemViewMode = 'ficha' | 'tx' | 'history';

export const S = {
  // The snapshot, as the shell's query last read it.
  get snap(): Snapshot | null {
    return queryClient.getQueryData<Snapshot>(SNAPSHOT_KEY) ?? null;
  },
  booted: false,
  // The login, with why the session ended; the notice to log in again in
  // another tab while something written is on screen.
  login: null as { why: string | null } | null,
  relogin: null as string | null,
  // How one gets in, as the server's 401 says: with GitHub, or in personal
  // mode (#503) by the link scripts/local.sh prints.
  entry: 'password' as 'password' | 'link',
  // Whether the notice's login was opened: only then does an answer that
  // went well mean the person is back (the reads go as ronin, not as them).
  reloginOpened: false,
  sel: null as string | null,
  open: [] as string[],
  // The tabs pinned: an item opened from elsewhere doesn't take their place.
  pinned: [] as string[],
  runIdx: {} as Record<string, number>,
  pendingRun: null as string | null,
  filter: null as 'running' | 'queue' | null,
  q: '',
  view: {} as Record<string, ItemViewMode>,
  doc: {} as Record<string, string>,
  ficha: {} as Record<string, string>,
  fichaOpen: {} as Record<string, boolean>,
  scope: 'all' as 'all' | 'cycle',
  project: '',
  // What was opened by its number without being in the list (#100): a
  // closed issue, a PR without an issue.
  extra: {} as Record<string, Item>,
  newIssue: null as NewIssue | null,
  keysHelp: false,
  toast: null as { message: string; url?: string; id: number; leaving?: boolean } | null,
  revSent: {} as Record<string, { repo: string; pr: number; decision: 'APPROVED' | 'CHANGES_REQUESTED'; readAt: string | null; at: number }>,
  page: null as Page,
  // A phone shows the sidebar (list) or the page (detail).
  m: 'list' as 'list' | 'detail',
  ped: { n: null as number | null, run: null as string | null },
  reu: { n: null as number | null, run: null as string | null },
  // The app open, and the apps launched from here, by repo, until the snapshot sees them.
  xpl: { repo: null as string | null, app: null as string | null, launched: {} as Record<string, { app: string; at: number }> },
  xnow: null as { repo: string; app: string } | null,
  mt: { tab: 'trabajo' as MetricsTab },
  aj: {
    sec: 'perfil',
    login: null as string | null,
    repo: null as string | null,
    cuenta: null as string | null,
    f: null as string | null,
    integration: null as string | null,
    workspace: null as string | null,
    visits: 0,
  },
};
// The sidebar's Linear filter (#101), remembered per browser.
try {
  Object.assign(S, JSON.parse(localStorage.getItem('ronin-scope') ?? '{}'));
} catch {
  /* sin storage */
}
export function saveScope() {
  try {
    localStorage.setItem('ronin-scope', JSON.stringify({ scope: S.scope, project: S.project }));
  } catch {
    /* sin storage */
  }
}

// ---------- who's told
const listeners = new Set<() => void>();
let version = 0;
export const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const getVersion = () => version;
export function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

// ---------- the API
export class Unauthorized extends Error {}

// Why the session ended, in the server's words when it says more than that
// there's none (an account that changed its password).
async function sessionEnded(response: Response) {
  const body = (await response.json().catch(() => null)) as { error?: string; entry?: string } | null;
  if (body?.entry === 'link') S.entry = 'link';
  const why = body?.error;
  return why && why !== 'sin sesión' ? why : 'Tu sesión del tablero venció. Vuelve a entrar.';
}

// Personal mode's way in (#503): there's no button, just the command.
export const LINK_ENTRY = 'En la carpeta de ronin, corre scripts/local.sh open y abre el enlace que imprime. Vale 10 minutos y una sola vez.';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { ...init, headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) } });
  if (response.status === 401) throw new Unauthorized(await sessionEnded(response));
  if (S.relogin && S.reloginOpened) {
    S.relogin = null;
    S.reloginOpened = false;
    changed();
  }
  if (!response.ok) {
    // The API's own explanation when it has one (an action it refused).
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    // The rest of it too, for whoever needs more than the words (a deploy's new plan, #158).
    throw Object.assign(new Error(body?.error ?? `${path}: ${response.status}`), { body });
  }
  return (response.status === 204 ? null : response.json()) as Promise<T>;
}

// The session ended. With something written on screen (a dialog open, a
// comment half done) the page stays: a notice on top logs in again in
// another tab, and what was written is still here to send again. Returns
// whether the page went to the login (otherwise the caller shows its error).
export function showLogin(error?: Error): boolean {
  const writing =
    document.querySelector('body > div > .scrim, body > .scrim') ||
    [...document.querySelectorAll<HTMLTextAreaElement>('#shell textarea')].some((area) => area.value.trim());
  if (error && writing) {
    S.relogin = error.message;
    // With a link there's no button to open: the next answer that goes well means the person is back.
    S.reloginOpened = S.entry === 'link';
    changed();
    return false;
  }
  S.login = { why: error && S.snap ? error.message : null };
  changed();
  return true;
}

// ---------- items

// What the session can do in a repo (#174): the server says it per repo; an
// admin does everything. The server refuses anyway, this only hides it.
export function canDo(repo: string, perm: string, snap = S.snap): boolean {
  if (snap?.access.admin) return true;
  const entry = snap?.access.repos.find((r) => r.repo === repo) as { perms?: Record<string, boolean> } | undefined;
  if (!entry) return false;
  return entry.perms ? entry.perms[perm] : perm !== 'desplegar';
}

export const repoColor = (repo: string, repos = S.snap?.repos ?? []) => `var(--repo-${Math.max(0, repos.indexOf(repo)) % 4})`;
export const repoShort = (repo: string) => repo.split('/')[1] ?? repo;
// An item of the snapshot's, or one opened by its number (S.extra).
export const itemOf = (snap: Snapshot | null | undefined, id: string | null): Item | undefined =>
  id ? (snap?.items.find((item) => item.id === id) ?? S.extra[id]) : undefined;
export const itemById = (id: string | null): Item | undefined => itemOf(S.snap, id);
// Not in the sidebar (a team issue nobody took, a closed one): known by its number.
// Another tracker's work the sidebar doesn't have (a done one, opened from
// its request or from Siguiendo): by its id, in `repo` when it's known, or
// in its workspace's first repo; the server finds it by the id anyway.
export function knowItem(id: string, kind: 'issue' | 'pr', repo?: string) {
  if (itemById(id)) return;
  const n = /^(.+)#(\d+)$/.exec(id);
  if (n) {
    S.extra[id] = { id, repo: n[1], number: Number(n[2]), kind, title: `#${n[2]}`, status: 'open', runs: 0, listed: false } as unknown as Item;
    return;
  }
  const work = /^([a-z0-9-]+)\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(id);
  const home = work && S.snap?.workspaces?.list.find((w) => w.slug === work[1] || w.aliases?.includes(work[1]));
  const where = repo ?? home?.repos[0] ?? S.snap?.repos[0];
  if (work && where) S.extra[id] = { id, repo: where, key: work[2], kind: 'issue', title: work[2], status: 'open', runs: 0, listed: false } as unknown as Item;
}
// The open issues of a workspace's other tracker that ronin doesn't have
// yet (#501, B6d), for the sidebar. Each is an item too (#699), known as
// one opened by its number is: by the id it keeps once delegated
// (`<workspace>/ENG-12`), in its workspace's first repo, so its page opens
// like a GitHub issue nobody took.
export interface TrackerIssue {
  id: string;
  key: string;
  title: string;
  url: string;
  updatedAt: string;
}
export interface TrackerQueue {
  workspace: string;
  name: string;
  label: string;
  repos: string[];
  issues: TrackerIssue[];
}
export const TRACKER_KEY = ['tracker'];
export const trackerItemId = (queue: TrackerQueue, issue: TrackerIssue) => `${queue.workspace}/${issue.key}`;
// The key of another tracker's item (ENG-12) from its id, null for a repo's.
// The workspace's other tracker of a repo the person can act on, as the
// sidebar last read it: where its new issues are created. Null for GitHub Issues.
export const trackerOfRepo = (repo: string): TrackerQueue | null =>
  queryClient.getQueryData<{ queues: TrackerQueue[] }>(TRACKER_KEY)?.queues.find((q) => q.repos.includes(repo)) ?? null;
export const trackerKeyOf = (id: string): string | null => /^[a-z0-9-]+\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(id)?.[1] ?? null;

export async function readTracker(): Promise<{ queues: TrackerQueue[] }> {
  const read = await api<{ queues: TrackerQueue[] }>('/api/tracker');
  let added = false;
  for (const queue of read.queues)
    for (const issue of queue.issues) {
      const id = trackerItemId(queue, issue);
      if (S.extra[id]?.title === issue.title) continue;
      S.extra[id] = {
        id,
        repo: queue.repos[0],
        key: issue.key,
        kind: 'issue',
        title: issue.title,
        url: issue.url,
        status: 'open',
        runs: 0,
        listed: false,
      } as unknown as Item;
      added = true;
    }
  if (added) changed();
  return read;
}

export const safeRepo = (repo: string) => /^[\w.-]+\/[\w.-]+$/.test(repo);
export const md = (text: string, repo: string) => markdown(text, repo, S.snap?.repos ?? []);

// ---------- Linear (#101)
export const linearRepos = () => S.snap?.linear ?? [];
export const currentCycleOf = (repo: string) => linearRepos().find((l) => l.repo === repo)?.cycle ?? null;
// A project's color follows the project, never its rank: the projects known
// to the page in name order, the first four with a color each, the rest gray.
export function projectColor(id: string, snap = S.snap, qc = queryClient): string {
  const names = new Map<string, string>();
  for (const item of snap?.items ?? []) if (item.linear?.project) names.set(item.linear.project.id, item.linear.project.name);
  const today = qc.getQueryData<{ cycles: Array<{ issues: Array<{ project?: { id: string; name: string } | null }> }> }>(['today']);
  for (const c of today?.cycles ?? []) for (const i of c.issues) if (i.project) names.set(i.project.id, i.project.name);
  const order = [...names].sort((a, b) => a[1].localeCompare(b[1], 'es')).map(([pid]) => pid);
  const k = order.indexOf(id);
  return k >= 0 && k < 4 ? `var(--proj-${k})` : 'var(--proj-other)';
}
export const inScope = (item: Item) => (S.scope !== 'cycle' || item.linear?.cycle?.current) && (!S.project || item.linear?.project?.id === S.project);

// ---------- an item's page (#85)
// What was read of an item, from the cache.
export const detailOf = (id: string) => queryClient.getQueryData<ItemDetail>(detailKey(id));
const runsRead = (id: string) => queryClient.getQueryData<ItemRun[]>(runsKey(id));
// What was asked of ronin on it from the tablero, newest first: read with its runs.
export const itemCommands = (id: string): ItemCommand[] => queryClient.getQueryData<ItemCommand[]>(commandsKey(id)) ?? [];
// The item's runs: the ones read, or its last one until they are.
export const itemRuns = (item: Item): ItemRun[] => runsRead(item.id) ?? (item.lastRun ? [item.lastRun as ItemRun] : []);
// The item's page by default; the transcript for what has no page (a release's entry in Novedades).
export const viewOf = (item: Item) => S.view[item.id] ?? (item.kind === 'other' ? 'tx' : 'ficha');
// The tab its page shows, once its detail is read.
export function docOf(item: Item): string | null {
  const d = detailOf(item.id);
  return d
    ? docShown(
        docTabsOf(item, d, Boolean(xplOfItem(item.id)), hasPreviewTab(item, itemRuns(item), itemCommands(item.id)), wordsOfRepo(item.repo)),
        S.doc[item.id],
      )
    : null;
}

// ---------- deciding, reviewing (#195, #111)
// A PR of ronin's that's ready for someone to decide: open, not a draft,
// nobody approved it yet and no agent is on it.
function awaitsDecision(item: Item) {
  const pr = item.pr;
  return Boolean(pr && S.snap?.ronin) && sameLogin(pr!.author, S.snap!.ronin) && !pr!.isDraft && pr!.reviewDecision !== 'APPROVED' && item.status !== 'running';
}

// How a repo's integrations name a change and an issue (#611), from the
// snapshot: the words of plain functions, outside React (shell/hooks.ts has
// the components').
const vocabularyOf = (repo: string) => (S.snap?.vocabulary as Record<string, Vocabulary> | undefined)?.[repo];
export const wordsOfRepo = (repo: string): Words => wordsOf(vocabularyOf(repo));
const commonWordsOfSnap = (): Words => commonWords((S.snap?.repos ?? []).map(vocabularyOf));

// In the sidebar's order: repo by repo, as listed. From where the page is,
// so one just decided (no longer waiting) still moves on.
export function movePr(step: 1 | -1) {
  const listed = (S.snap?.repos ?? []).flatMap((repo) => (S.snap?.items ?? []).filter((i) => i.repo === repo && i.listed && i.status !== 'blocked'));
  // A ronin PR is listed as its issue: its own page is the issue's too.
  const here = (i: Item) => i.id === S.sel || Boolean(i.pr && `${i.repo}#${i.pr.number}` === S.sel);
  const at = listed.findIndex(here);
  for (let k = 1; k <= listed.length; k++) {
    const i = listed[((at < 0 ? (step > 0 ? -1 : 0) : at) + step * k + listed.length * k) % listed.length];
    if (awaitsDecision(i) && !here(i)) return void select(i.id);
  }
  toast(`Ningún otro ${commonWordsOfSnap().change.one} de ronin espera una decisión.`);
}

// An approval or a request for changes shows on the PR's chips at once,
// until a snapshot brings a read of the repo newer than the one at hand when
// it was sent (the server reads it again right after); a couple of minutes
// at most, if that read never comes.
const REVIEW_SHOWN_MS = 120_000;
const repoReadAt = (repo: string, snap = S.snap) => snap?.github?.find((g) => g.repo === repo)?.fetchedAt ?? null;

// The snapshot with the reviews sent on its PRs' chips (a new one, for the
// pages that read it), and on the items opened by their number.
function withSentReviews(snap: Snapshot): Snapshot {
  for (const [key, sent] of Object.entries(S.revSent)) {
    if (repoReadAt(sent.repo, snap) !== sent.readAt || Date.now() - sent.at > REVIEW_SHOWN_MS) delete S.revSent[key];
  }
  const sentOn = (item: Item) => Object.values(S.revSent).find((sent) => item.repo === sent.repo && item.pr?.number === sent.pr);
  for (const item of Object.values(S.extra)) {
    const sent = sentOn(item);
    if (sent) (item.pr as { reviewDecision?: string }).reviewDecision = sent.decision;
  }
  if (!snap.items.some(sentOn)) return snap;
  return { ...snap, items: snap.items.map((item) => (sentOn(item) ? { ...item, pr: { ...item.pr!, reviewDecision: sentOn(item)!.decision } } : item)) };
}

export function reviewed(key: string, pr: number, decision: 'APPROVED' | 'CHANGES_REQUESTED') {
  const item = itemById(key);
  if (!item) return;
  S.revSent[`${item.repo}#${pr}`] = { repo: item.repo, pr, decision, readAt: repoReadAt(item.repo), at: Date.now() };
  if (S.snap) queryClient.setQueryData(SNAPSHOT_KEY, withSentReviews(S.snap));
  changed();
}

// One shown at once that GitHub didn't take (#368): the chips go back to
// what the last read said, on the next snapshot.
export function unreviewed(key: string, pr: number) {
  const item = itemById(key);
  if (!item) return;
  delete S.revSent[`${item.repo}#${pr}`];
  void refresh();
  changed();
}

// ---------- overlays
let toastTimer = 0;
const TOAST_OUT_MS = 180;
export function toast(message: string, url?: string) {
  // The newest says it all: one on top of another can't be read.
  clearTimeout(toastTimer);
  S.toast = { message, url, id: (S.toast?.id ?? 0) + 1 };
  changed();
  // It goes with a fade (the only thing that does, app.css), then it's gone.
  toastTimer = window.setTimeout(() => {
    S.toast = { ...S.toast!, leaving: true };
    changed();
    toastTimer = window.setTimeout(() => {
      S.toast = null;
      changed();
    }, TOAST_OUT_MS);
  }, 5000);
}

export function toggleKeysHelp() {
  S.keysHelp = !S.keysHelp;
  changed();
}

// A key of its own: randomUUID only exists over HTTPS or on localhost.
const dialogKey = () =>
  typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

// `prefill`: what a review thread in Archivos starts it with (#458).
export function openNewIssue(repo: string, prefill: { title?: string; body?: string } = {}) {
  const apps = (S.snap?.apps as Record<string, string[]> | undefined)?.[repo] ?? [];
  S.newIssue = {
    repo,
    title: prefill.title ?? '',
    body: prefill.body ?? '',
    after: 'none',
    app: apps[0] ?? '',
    instruction: '',
    projectId: '',
    cycleId: '',
    tab: 'write',
    sending: false,
    error: null,
    key: dialogKey(),
  };
  changed();
}

export function closeNewIssue() {
  if (S.newIssue?.sending) return;
  S.newIssue = null;
  changed();
}

export async function sendNewIssue() {
  const n = S.newIssue;
  if (!n || n.sending || !n.title.trim()) return;
  n.sending = true;
  n.error = null;
  changed();
  try {
    const command = n.after === 'spike' || n.after === 'spec';
    // In another tracker (Linear) it has a key (ENG-12), not a number.
    const created = await api<{ id: string; number?: number; key?: string; url: string }>(`/api/repos/${n.repo}/issues`, {
      method: 'POST',
      body: JSON.stringify({
        title: n.title,
        body: n.body,
        after: n.after,
        key: n.key,
        ...(command ? { app: n.app, instruction: n.instruction } : {}),
        ...(n.projectId ? { projectId: n.projectId } : {}),
        ...(n.cycleId ? { cycleId: n.cycleId } : {}),
      }),
    });
    S.newIssue = null;
    changed();
    // Its spec (#772): the conversation, asked for as from the issue's Acciones.
    let specError: string | null = null;
    if (n.after === 'spec') {
      const { startSpec } = await import('../lib/spec.js');
      await startSpec(created.id, { ...(n.app ? { app: n.app } : {}), ...(n.instruction ? { text: n.instruction } : {}) }).catch((error: unknown) => {
        specError = (error as Error).message;
      });
    }
    const synced = (n.projectId || n.cycleId) && !created.key;
    toast(
      `Listo: creaste ${wordsOfRepo(n.repo).issue.ref(created.key ?? created.number!)}${n.after === 'assign' ? ' y se lo delegaste a ronin' : n.after === 'spec' ? (specError ? `, pero no se pudo pedir el spec: ${specError}` : ' y pediste su spec: ronin te responde en el issue') : command ? ` y pediste /${n.after}` : ''}.${synced ? ' El proyecto y el ciclo se le ponen en Linear apenas la sincronización lo cree allí.' : ''}`,
      created.url,
    );
    await refresh();
    void select(created.id);
  } catch (error) {
    if (error instanceof Unauthorized && showLogin(error)) return;
    n.sending = false;
    n.error = `No se pudo: ${(error as Error).message}`;
    changed();
  }
}

// Explorar ahora (pages/explorations/ExploreNow.tsx), open on its own: the
// app's page and its exploration PR's head open it.
export function openExploreNow(repo: string, app: string) {
  if (S.xnow) return;
  S.xnow = { repo, app };
  changed();
}

export function closeExploreNow() {
  if (!S.xnow) return;
  S.xnow = null;
  changed();
}

// ---------- explorations (#155)
// One row per app a repo explores, from the snapshot; the list
// (/api/explorations) adds its exploration PR's findings counted, the last
// run and the next. An app's page is its repo's exploration PR's page (#93),
// headed as the app's; with no PR open, a page of its own until ronin opens one.
export const xplRows = (snap: Snapshot | null = S.snap): ExplorationRow[] => (snap?.exploraciones ?? []) as ExplorationRow[];
const xplRow0 = (repo: string | null, app: string | null) => xplRows().find((r) => r.repo === repo && r.app === app) ?? null;
export const xplList = () => queryClient.getQueryData<ExplorationListRow[]>(EXPLORATIONS_KEY) ?? null;
const xplListRow = (r: ExplorationRow) => xplList()?.find((x) => x.repo === r.repo && x.app === r.app) ?? null;
export const xplCounts = (r: ExplorationRow) => xplListRow(r)?.fichas ?? null;
export const xplToDecide = () => xplRows().reduce((n, r) => n + (xplCounts(r)?.decidir ?? 0), 0);
const xplPath = (repo: string, app: string) => `/exploraciones/${repo}/${encodeURIComponent(app)}`;
// The app whose page an item is: its repo's exploration PR, the app open
// now when the repo explores more than one.
export function xplOfItem(id: string, rows = xplRows()): ExplorationRow | null {
  const mine = rows.filter((r) => r.pr?.id === id);
  return mine.find((r) => r.repo === S.xpl.repo && r.app === S.xpl.app) ?? mine[0] ?? null;
}
// An issue or a PR at the same path as on GitHub: /<owner>/<repo>/issues/<n>
// or /<owner>/<repo>/pull/<n>. One whose kind isn't known yet goes as an
// issue, as GitHub does, until its detail says (readDetail). Another
// tracker's work (<workspace>/ENG-12) goes under its workspace:
// /<workspace>/pulls/ENG-12 once it has a PR, /<workspace>/issues/ENG-12 before.
export function itemPath(id: string) {
  const xr = xplOfItem(id);
  if (xr) return xplPath(xr.repo, xr.app);
  const key = trackerKeyOf(id);
  if (key) {
    const item = itemById(id);
    const withPr = !!item && (!!item.pr || !!item.prs?.length || !!item.slices?.some((s) => s.prNumber));

    return `/${id.slice(0, id.indexOf('/'))}/${withPr ? 'pulls' : 'issues'}/${key}`;
  }

  const ref = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(id);
  if (!ref) return `/i/${encodeURIComponent(id)}`;
  return `/${ref[1]}/${itemById(id)?.kind === 'pr' ? 'pull' : 'issues'}/${ref[2]}`;
}
// Its path, with the finding open (?f=) and the tab chosen (?tab=).
export function itemUrl(id: string) {
  const query = new URLSearchParams();
  if (S.ficha[id]) query.set('f', S.ficha[id]);
  if (S.doc[id]) query.set('tab', S.doc[id]);
  const search = query.toString();
  return `${itemPath(id)}${search ? `?${search}` : ''}`;
}

// The list (the shell's query, which the sidebar counts too), and read again now.
export async function readExplorations(): Promise<ExplorationListRow[]> {
  try {
    return (await api<{ apps: ExplorationListRow[] }>('/api/explorations')).apps;
  } catch (error) {
    if (error instanceof Unauthorized) showLogin(error);
    throw error;
  }
}
export async function loadExplorations() {
  try {
    await queryClient.fetchQuery({ queryKey: EXPLORATIONS_KEY, queryFn: readExplorations, staleTime: 0 });
  } catch {
    // The page says it (the query's error).
  }
}

export function explored(repo: string, app: string) {
  S.xpl.launched = { ...S.xpl.launched, [repo]: { app, at: Date.now() } };
  closeExploreNow();
  changed();
  void refresh().then(loadExplorations);
}

// ---------- going places
// The page opens on a phone, at the top.
function shown() {
  if (isMobile()) {
    S.m = 'detail';
    scrollTo(0, 0);
  }
}
function go(path: string) {
  if (location.pathname !== path) history.pushState(null, '', path);
}
// Leaves the item open, for one of the pages. A page drops the list's
// filter: in the sidebar one thing is marked at a time (chooseFilter).
function toPage(page: Page) {
  S.sel = null;
  S.page = page;
  S.filter = null;
}

// Corriendo ahora and En cola filter the list, next to the pages in the
// sidebar and marked like them, one at a time: chosen from a page, the
// page gives way to Hoy; chosen again, the filter goes.
export function chooseFilter(f: 'running' | 'queue') {
  const on = S.filter !== f;
  if (S.page) {
    toPage(null);
    go('/');
  }
  S.filter = on ? f : null;
  changed();
}

// To Hoy with the snapshot just read (a change of workspace): not read again.
export function toHome() {
  toPage(null);
  go('/');
  changed();
  shown();
}

export function goHome() {
  toHome();
  void refresh();
}

export function back() {
  S.m = 'list';
  changed();
  scrollTo(0, 0);
}

export function openExplorations() {
  toPage('exploraciones');
  go('/exploraciones');
  changed();
  shown();
  void loadExplorations();
}

// `ficha`: the finding to open, from the URL (?f=).
export function openExploration(repo: string, app: string, ficha?: string | null) {
  Object.assign(S.xpl, { repo, app });
  const r = xplRow0(repo, app);
  if (r?.pr) {
    if (ficha) {
      S.ficha[r.pr.id] = ficha;
      S.fichaOpen[r.pr.id] = true;
    }
    void select(r.pr.id);
    return;
  }
  toPage('exploracion');
  go(xplPath(repo, app));
  changed();
  shown();
  void loadExplorations();
}

export function openRequests() {
  toPage('pedidos');
  go('/pedidos');
  changed();
  shown();
}

// `run`: one of its runs to show on its Corridas tab (Hoy's timeline).
export function openRequest(n: number, run: string | null = null) {
  toPage('pedido');
  S.ped = { n, run };
  go(`/pedidos/${n}`);
  changed();
  shown();
}

// Despliegues (#158): admins only.
export function openDeploys() {
  toPage('despliegues');
  go('/despliegues');
  changed();
  shown();
}

// `tab`: trabajo (#222), pedidos (#428), autonomia (#739) or suscripcion (#234), each at its own address. Admins only.
export function openMetrics(tab: string = S.mt.tab) {
  toPage('metricas');
  S.mt.tab = tab in METRICS_PATH ? (tab as MetricsTab) : 'trabajo';
  go(METRICS_PATH[S.mt.tab]);
  changed();
  shown();
}

export function openMeetings() {
  toPage('reuniones');
  go('/reuniones');
  changed();
  shown();
}

// `run`: one of its runs, to open the page on (a run picked elsewhere).
export function openMeeting(n: number, run: string | null = null) {
  toPage('reunion');
  S.reu = { n, run };
  go(`/reuniones/${n}`);
  changed();
  shown();
}

// Ajustes (#174): its own sidebar (Tu cuenta, and Administración for
// admins) and one page per section.
export const AJ_SECTIONS: Record<string, { name: string; icon: string; admin?: boolean }> = {
  perfil: { name: 'Perfil', icon: '<circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6"/>' },
  notificaciones: { name: 'Notificaciones', icon: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/>' },
  general: {
    name: 'General',
    icon: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
    admin: true,
  },
  workspaces: { name: 'Workspaces', icon: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>', admin: true },
  repos: { name: 'Repositorios', icon: '<path d="M5 4h11l3 3v13H5zM9 9h6M9 13h6"/>', admin: true },
  exploracion: { name: 'Exploración', icon: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5M14 8l-2 4-4 2 2-4z"/>', admin: true },
  previews: { name: 'Previews', icon: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>', admin: true },
  instalacion: {
    name: 'Instalación',
    icon: '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
    admin: true,
  },
  usuarios: {
    name: 'Usuarios',
    icon: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1-3.5 3.5-5.5 6.5-5.5s5.5 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5c2 .7 3.2 2.6 3.7 5.5"/>',
    admin: true,
  },
  registro: { name: 'Registro', icon: '<path d="M4 6h16M4 12h16M4 18h10"/>', admin: true },
};
// Sections that moved (#501): their old addresses still arrive.
const AJ_MOVED: Record<string, string> = { conexiones: 'instalacion' };
const ajAllowed = (sec: string) => AJ_SECTIONS[sec] && (!AJ_SECTIONS[sec].admin || S.snap?.access.admin);

// `login`: one of the team (for Repos, the repo: owner/name; for
// Integraciones, the integration: github, claude, gmail); `cuenta`: one
// of the portal's accounts (#174, stage 3); `f`: the list's filter (todos,
// equipo, portal). The page is mounted again on each visit: it reads what to
// show, and reads it again.
//
// Workspaces (#501): `login` is the workspace's slug, and after a slash the
// page of one of its integrations (github, claude): `contoso/github`.
// Integraciones was a section of its own; its addresses, and the ones
// before it (cuentas, agentes), go to the workspace's page. `workspace` is
// whose they were (the one the dashboard is in without one).
//
// A repo's settings are in its workspace's page (#611): `slug/owner/name`.
// Repos was a section of its own, and its addresses go there; without
// workspaces (no database) it still is.
export function openSettings(sec = 'perfil', login: string | null = null, f: string | null = null, cuenta: string | null = null, workspace?: string | null) {
  if (sec === 'cuentas' || sec === 'agentes') [sec, login] = ['integraciones', 'claude'];
  const workspaces = S.snap?.integrations?.workspaces;
  if (sec === 'repos' && workspaces && login) {
    const asked = login;
    const home = workspaces.find((w) => w.repos.includes(asked))?.slug;
    [sec, login] = home ? ['workspaces', `${home}/${login}`] : ['workspaces', null];
  }
  if (sec === 'integraciones') {
    // Without one named, the workspace the dashboard is in; with none, the list (#662).
    const ws = workspace && /^[a-z0-9-]{1,40}$/.test(workspace) ? workspace : (S.snap?.workspaces?.current ?? null);
    [sec, login] = ['workspaces', ws ? (login && /^[a-z]+$/.test(login) ? `${ws}/${login}` : ws) : null];
  }
  S.aj.visits += 1;
  toPage('ajustes');
  sec = AJ_MOVED[sec] ?? sec;
  S.aj.sec = ajAllowed(sec) ? sec : 'perfil';
  S.aj.login = S.aj.sec === 'usuarios' && !cuenta ? login : null;
  S.aj.cuenta = S.aj.sec === 'usuarios' ? cuenta : null;
  const [slug, page, repoName] = S.aj.sec === 'workspaces' && login ? login.split('/') : [];
  S.aj.workspace = slug && /^[a-z0-9-]{1,40}$/.test(slug) ? slug : null;
  S.aj.repo = S.aj.sec === 'repos' ? login : S.aj.workspace && page && repoName ? `${page}/${repoName}` : null;
  S.aj.integration = S.aj.workspace && !repoName && page && /^[a-z]+$/.test(page) ? page : null;
  // Asked for once (Pedidos del portal → Usuarios); the page keeps the last one chosen.
  S.aj.f = f;
  const url = `/ajustes/${S.aj.sec}${S.aj.cuenta ? `/cuenta/${encodeURIComponent(S.aj.cuenta)}` : S.aj.login ? `/${encodeURIComponent(S.aj.login)}` : S.aj.workspace ? `/${S.aj.workspace}${S.aj.repo ? `/${S.aj.repo}` : S.aj.integration ? `/${S.aj.integration}` : ''}` : S.aj.repo ? `/${S.aj.repo}` : ''}`;
  if (location.pathname + location.search !== url) history.pushState(null, '', url);
  changed();
  if (sec) shown();
}

export function closeTab(id: string) {
  S.open = S.open.filter((x) => x !== id);
  S.pinned = S.pinned.filter((x) => x !== id);
  if (S.sel === id) {
    if (S.open[0]) void select(S.open[0]);
    else {
      S.sel = null;
      S.page = null;
      history.pushState(null, '', '/');
      changed();
    }
  } else changed();
}

// Pinning a tab keeps it open when another item opens over the one shown.
export function togglePin(id: string) {
  S.pinned = S.pinned.includes(id) ? S.pinned.filter((x) => x !== id) : [...S.pinned, id];
  changed();
}

// A slice's PR, on a page of its own: its title and number, not its
// issue's. By its number the PR would open as its issue, on the PR's tab
// (select); known here first, it doesn't. The one moving the issue brings
// the issue's facts of it (checks, review), which the snapshot has.
export function openSlice(issue: Item, prNumber: number | null) {
  if (prNumber === null) return select(issue.id);
  const id = `${issue.repo}#${prNumber}`;
  if (!itemById(id))
    S.extra[id] = {
      id,
      repo: issue.repo,
      number: prNumber,
      kind: 'pr',
      title: `#${prNumber}`,
      status: 'open',
      runs: 0,
      listed: false,
      ...(issue.pr?.number === prNumber ? { pr: issue.pr } : {}),
    } as unknown as Item;
  return select(id);
}

// The snapshot's issue whose PR this is, when the PR isn't an item itself.
function issueOfPr(id: string): string | null {
  const n = /^(.+)#(\d+)$/.exec(id);
  if (!n || itemById(id)) return null;
  const host = S.snap?.items.find((item) => item.repo === n[1] && item.kind === 'issue' && item.pr?.number === Number(n[2]));
  return host?.id ?? null;
}

// `kind`: what the path said it is (/issues/ or /pull/), for one the sidebar
// doesn't have.
export async function select(id: string, kind: 'issue' | 'pr' = 'issue') {
  // A meeting's run opens the meeting's page, on that run (#62).
  const reu = /:meeting-read:reunión R-(\d+)/.exec(id);
  if (reu) {
    const runId = S.pendingRun;
    S.pendingRun = null;
    openMeeting(Number(reu[1]), runId);
    return;
  }
  // A portal request's run (Hoy's timeline) opens the request's page, on that run (#132).
  const ped = /:portal-(?:request|prototype):pedido P-(\d+)/.exec(id);
  if (ped) {
    const runId = S.pendingRun;
    S.pendingRun = null;
    openRequest(Number(ped[1]), runId);
    return;
  }
  // A PR that moves an issue (its open slice's, the one that closes it) is
  // that issue, on the PR's tab: by its own number it's not an item, and
  // would open without its checks, its review or its preview.
  const host = issueOfPr(id);
  if (host) {
    S.doc[host] = S.doc[id] ?? 'pr';
    delete S.doc[id];
    id = host;
  }
  // An item of another workspace (a link, a search): into that one first,
  // since what's read is narrowed to the workspace the page is in (#708).
  const { enterWorkspace, workspaceOfItem } = await import('./workspace.js');
  const home = workspaceOfItem(id);
  if (home && home.slug !== S.snap?.workspaces?.current) await enterWorkspace(home.slug, { stay: true });
  knowItem(id, host ? 'issue' : kind);
  // An exploration PR is its app's page (#155).
  const xr = xplOfItem(id);
  if (xr) Object.assign(S.xpl, { repo: xr.repo, app: xr.app });
  S.page = xr ? 'exploracion' : null;
  S.runIdx[id] = 0;
  delete S.view[id];
  if (!S.open.includes(id)) {
    // Over the tab shown, unless it's pinned; from Hoy or another page, a new one.
    const at = S.open.indexOf(S.sel ?? '');
    if (at >= 0 && !S.pinned.includes(S.sel!)) S.open[at] = id;
    else S.open.push(id);
  }
  S.sel = id;
  const path = itemPath(id);
  if (location.pathname !== path) history.pushState(null, '', itemUrl(id));
  changed();
  shown();
  void loadDetail(id);
  await loadRuns(id);
}

// ---------- reading
// What an item's page reads (hooks.ts), as queries: the page's own, the
// shell's when it opens the item, the sidebar's and the context column's
// share them.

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
  // One opened by its number takes its kind and title from GitHub.
  const extra = S.extra[id] as (Item & { url?: string }) | undefined;
  const ref = (d as { ref?: { kind: 'issue' | 'pr' } }).ref;
  const doc = extra && (ref?.kind === 'pr' ? d.pr : d.issue);
  if (extra && doc) {
    Object.assign(extra, { kind: ref!.kind, title: doc.title, url: doc.url, status: doc.state === 'OPEN' ? 'open' : 'ok' });
    // Opened as an issue and it's a PR, or the other way round: its path.
    const path = itemPath(id);
    if (S.sel === id && location.pathname !== path && !path.startsWith('/exploraciones/')) history.replaceState(null, '', `${path}${location.search}`);
  }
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
    ({ runs, commands } = await api<{ runs: ItemRun[]; commands?: ItemCommand[] }>(`/api/items/${encodeURIComponent(id)}`));
    queryClient.setQueryData(commandsKey(id), commands ?? []);
  } catch (error) {
    if (error instanceof Unauthorized) showLogin(error);
    throw error;
  }
  const index = S.runIdx[id] ?? 0;
  if (before && index > 0)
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

export function showRun(key: string, index: number, view: ItemViewMode) {
  S.view[key] = view;
  S.runIdx[key] = index;
  changed();
}

// The tab chosen goes in the address (?tab=), so reloading the page or
// sharing the link opens it again (boot, followPath).
export function showDoc(key: string, tab: string) {
  S.doc[key] = tab;
  if (S.sel === key) {
    const url = itemUrl(key);
    if (location.pathname + location.search !== url) history.replaceState(null, '', url);
  }
  changed();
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

// ---------- routes
// /pedidos, /pedidos/<n> (#132), /portal (the accounts, admins only),
// /reuniones and /reuniones/<n> (#62), /exploraciones and
// /exploraciones/<owner>/<repo>/<app> (#155), /despliegues (#158, admins
// only), /metricas[/suscripcion] (#222, admins only), /ajustes/… (#174):
// false for any other path.
export function openPortalPath(): boolean {
  const n = /^\/pedidos\/(\d+)$/.exec(location.pathname)?.[1];
  const r = /^\/reuniones\/(\d+)$/.exec(location.pathname)?.[1];
  const x = /^\/exploraciones\/([\w.-]+\/[\w.-]+)\/([^/]+)$/.exec(location.pathname);
  const aj = /^\/ajustes(?:\/(\w+))?(?:\/([\w-]+))?(?:\/([\w.-]+))?(?:\/([\w.-]+))?$/.exec(location.pathname);
  if (aj && aj[1] === 'usuarios' && aj[2] === 'cuenta' && aj[3]) openSettings('usuarios', null, null, aj[3]);
  else if (aj && aj[1] === 'repos' && aj[3]) openSettings('repos', `${aj[2]}/${aj[3]}`);
  else if (aj && aj[1] === 'integraciones') openSettings('integraciones', aj[2] ?? null, null, null, new URLSearchParams(location.search).get('w'));
  else if (aj && aj[1] === 'workspaces' && aj[4]) openSettings('workspaces', `${aj[2]}/${aj[3]}/${aj[4]}`);
  else if (aj && aj[1] === 'workspaces' && aj[3]) openSettings('workspaces', `${aj[2]}/${aj[3]}`);
  else if (aj) openSettings(aj[1] ?? 'perfil', aj[2] ?? null);
  else if (x) openExploration(x[1], decodeURIComponent(x[2]), new URLSearchParams(location.search).get('f'));
  else if (location.pathname === '/exploraciones') openExplorations();
  else if (location.pathname === '/despliegues' && S.snap!.despliegues) openDeploys();
  else if (/^\/metricas(\/(suscripcion|pedidos|autonomia))?$/.test(location.pathname) && S.snap!.access?.admin)
    openMetrics(location.pathname.split('/')[2] ?? 'trabajo');
  else if (r) openMeeting(Number(r));
  else if (location.pathname === '/reuniones') openMeetings();
  else if (n) openRequest(Number(n));
  else if (location.pathname === '/pedidos') openRequests();
  else if (location.pathname === '/portal' && S.snap!.portalAdmin) openSettings('usuarios', null, 'portal');
  else return false;
  return true;
}

// The item a path opens, and its kind when the path says it. /i/<id> was the
// path before (/i/owner%2Frepo%23n, /i/workspace%2FENG-12): links copied then still open.
// A tracker work's id with a slug its workspace had before (#662): the id
// it has now. Any other id stays as it is.
export function currentItemId(id: string): string {
  const tracker = /^([a-z0-9-]{1,40})\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(id);
  if (!tracker) return id;
  const renamed = S.snap?.workspaces?.list.find((w) => w.aliases?.includes(tracker[1]));

  return renamed ? `${renamed.slug}/${tracker[2]}` : id;
}

export function itemFromPath(): { id: string; kind?: 'issue' | 'pr' } | null {
  const github = /^\/([\w.-]+\/[\w.-]+)\/(issues|pull)\/(\d+)$/.exec(location.pathname);
  if (github) return { id: `${github[1]}#${github[3]}`, kind: github[2] === 'pull' ? 'pr' : 'issue' };
  // Another tracker's work: its key has letters before the dash, a GitHub number doesn't.
  const tracker = /^\/([a-z0-9-]{1,40})\/(?:issues|pulls)\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(location.pathname);
  if (tracker) return { id: currentItemId(`${tracker[1]}/${tracker[2]}`) };
  const old = /^\/i\/(.+)$/.exec(location.pathname);
  return old ? { id: currentItemId(decodeURIComponent(old[1])) } : null;
}

// The tab the address asks for (showDoc); one the item doesn't have falls
// to its first (docOf).
function tabFromPath(id: string) {
  const tab = new URLSearchParams(location.search).get('tab');
  if (tab) S.doc[id] = tab;
  else delete S.doc[id];
}

// Back and forward.
export function followPath() {
  const from = itemFromPath();
  if (from) tabFromPath(from.id);
  if (from) void select(from.id, from.kind);
  else if (openPortalPath()) return;
  else {
    S.page = null;
    S.sel = null;
    changed();
  }
}

let booting = false;
export async function boot() {
  if (booting) return;
  booting = true;
  // The link to set the password (#617) opens its page, signed in or not.
  if (location.pathname === '/contrasena') {
    showLogin();
    return;
  }
  try {
    await api('/api/auth/me');
  } catch {
    showLogin();
    return;
  }
  await refresh();
  if (!S.snap) return;
  S.booted = true;
  S.login = null;
  // Open from the start: whatever is running right now.
  S.open = S.snap.items.filter((item) => item.status === 'running').map((item) => item.id);
  const from = itemFromPath();
  const fromPath = from?.id ?? null;
  // An old /i/… link, or a tracker work's with a slug its workspace had
  // before (#662): the address bar takes the path it has now.
  if (fromPath && !from?.kind) {
    const path = itemPath(fromPath);
    if (!path.startsWith('/i/') && path !== location.pathname) history.replaceState(null, '', `${path}${location.search}`);
  }
  void import('./workspace.js').then(({ followRenamedWorkspace }) => followRenamedWorkspace());
  if (fromPath) tabFromPath(fromPath);
  const ficha = new URLSearchParams(location.search).get('f');
  if (fromPath && ficha) {
    S.ficha[fromPath] = ficha;
    S.fichaOpen[fromPath] = true;
  }
  if (from) await select(from.id, from.kind);
  else if (!openPortalPath()) changed();
  listenLive();
}

// What changed, as it happens (#446): the API's stream names it, and what
// the page shows of it is read again. A command on the repo of the item
// open: its runs and commands; one that ended: the snapshot and the item
// open too (a preview up or down, the conflicts it solved). What the probe
// saw change (personal mode): the item open. A finding decided: the exploration PR's findings. Back from a cut: everything open. Without a
// database the stream isn't there, and the pages go on polling.
let live: EventSource | null = null;
// Its page and, if Archivos is open, its PR's files (pages/item/files/model.ts's key).
function reloadItem(id: string) {
  void loadDetail(id);
  void queryClient.invalidateQueries({ queryKey: ['item-files', id] });
}

function listenLive() {
  if (live || typeof EventSource === 'undefined') return;
  const stream = new EventSource('/api/events');
  live = stream;
  let lost = false;
  const again = () => {
    if (S.sel) void loadRuns(S.sel);
    if (S.sel) void queryClient.invalidateQueries({ queryKey: ['exploration', S.sel] });
    void refresh();
  };
  stream.addEventListener('command', (event) => {
    const command = JSON.parse((event as MessageEvent<string>).data) as { repo?: string; status?: string };
    if (S.sel && command.repo && S.sel.startsWith(`${command.repo}#`)) void loadRuns(S.sel);
    // On an exploration PR: what was asked on its findings, and their state.
    if (S.sel && S.sel === `${command.repo}#${(command as { number?: number }).number}`)
      void queryClient.invalidateQueries({ queryKey: ['exploration', S.sel] });
    // One that ended: what it left (the conflicts it solved), on the item open too (#641).
    if (command.status === 'done' || command.status === 'failed') {
      void refresh();
      if (S.sel && command.repo && S.sel.startsWith(`${command.repo}#`)) reloadItem(S.sel);
    }
  });
  // Something changed on GitHub that the probe saw, without webhooks (#641):
  // the item open, if it's of that repo. The sidebar, on its next read.
  stream.addEventListener('github', (event) => {
    const change = JSON.parse((event as MessageEvent<string>).data) as { repo?: string };
    if (S.sel && change.repo && S.sel.startsWith(`${change.repo}#`)) reloadItem(S.sel);
  });
  // A finding decided by someone (#446): the open exploration PR's findings.
  stream.addEventListener('ficha', (event) => {
    const ficha = JSON.parse((event as MessageEvent<string>).data) as { repo?: string; number?: number };
    if (S.sel && ficha.repo && S.sel === `${ficha.repo}#${ficha.number}`) void queryClient.invalidateQueries({ queryKey: ['exploration', S.sel] });
  });
  // A spec's conversation changed (#772): the one open reads itself again, and the sidebar its state, now and then.
  let specRefresh = 0;
  stream.addEventListener('spec', () => {
    void queryClient.invalidateQueries({ queryKey: ['spec'] });
    void queryClient.invalidateQueries({ queryKey: ['spec-files'] });
    if (specRefresh) return;
    specRefresh = window.setTimeout(() => {
      specRefresh = 0;
      void refresh();
    }, 3_000);
  });
  // A PR's presentation asked, being made or done (#479): Archivos reads it again.
  stream.addEventListener('presentation', () => {
    void queryClient.invalidateQueries({ queryKey: ['item-presentation'] });
  });
  stream.addEventListener('reconnected', again);
  stream.addEventListener('ready', () => {
    if (lost) again();
    lost = false;
  });
  stream.onerror = () => {
    lost = true;
  };
}

export async function logout() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  showLogin();
}

export const MINUTE = MIN;

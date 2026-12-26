import { wholeFromQuery } from './whole.js';
import { queryClient, S, changed } from './store.js';
import { api, showLogin } from './api.js';
import { itemPath } from './explorations.js';
import {
  openExplorations,
  openExploration,
  openRequests,
  openRequest,
  openProject,
  openDeploys,
  openMetrics,
  openMeetings,
  openMeeting,
  openSettings,
  select,
} from './navigation.js';
import { loadDetail, loadRuns, refresh } from './reading.js';
import { itemById } from './items.js';
import { liveTextArrived } from '@apps/dashboard/src/lib/spec-live.js';
import { chatChanged, chatTextArrived } from '@apps/dashboard/src/lib/chat/events.js';

// ---------- routes
// /pedidos, /pedidos/<n> (#132), /proyectos/<n> (#954), /portal (the accounts, admins only),
// /reuniones and /reuniones/<n> (#62), /exploraciones and
// /exploraciones/<owner>/<repo>/<app> (#155), /despliegues (#158, admins
// only), /metricas[/suscripcion] (#222, admins only, once turned on), /ajustes/… (#174):
// false for any other path.
export function openPortalPath(): boolean {
  const n = /^\/pedidos\/(\d+)$/.exec(location.pathname)?.[1];
  const r = /^\/reuniones\/(\d+)$/.exec(location.pathname)?.[1];
  const proj = /^\/proyectos\/(\d+)$/.exec(location.pathname)?.[1];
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
  else if (/^\/metricas(\/(suscripcion|pedidos|autonomia))?$/.test(location.pathname) && S.snap!.metrics)
    openMetrics(location.pathname.split('/')[2] ?? 'trabajo');
  else if (r) openMeeting(Number(r));
  else if (proj) openProject(`project:${proj}`);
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

// The tab the address asks for (showDoc), and the file shown whole in it; one the item doesn't have falls
// to its first (docOf).
function tabFromPath(id: string) {
  const query = new URLSearchParams(location.search);
  const tab = query.get('tab');
  if (tab) S.doc[id] = tab;
  else delete S.doc[id];
  const whole = wholeFromQuery(query);
  if (whole) S.whole[id] = whole;
  else delete S.whole[id];
}

// Back and forward.
export function followPath() {
  // The role Pedidos has its own pages, which follow the address themselves (#1467).
  if (S.asker) return;

  const from = itemFromPath();
  if (from) tabFromPath(from.id);
  // The same item: only what its address says of it changed (a file shown whole).
  if (from && from.id === S.sel) changed();
  else if (from) void select(from.id, from.kind);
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
  let me: { asker?: boolean; name?: string };
  try {
    me = await api('/api/auth/me');
  } catch {
    showLogin();
    return;
  }
  // Nothing of the dashboard's is read for them: the API would say no.
  if (me.asker) {
    S.asker = { name: me.name ?? '' };
    changed();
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
  void import('../workspace.js').then(({ followRenamedWorkspace }) => followRenamedWorkspace());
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
// Cut, the page reads what's open again once it's back (#1184): also when
// it came back on a new stream.
let lost = false;
// A stream closed for good is opened again after this, longer each time.
const RETRY_FIRST_MS = 1_000;
const RETRY_MAX_MS = 30_000;
let retryMs = RETRY_FIRST_MS;
// EventSource.CLOSED: the browser won't try again.
const CLOSED = 2;
// Its page and, if Archivos is open, its PR's files (pages/item/files/model.ts's key).
function reloadItem(id: string) {
  void loadDetail(id);
  void queryClient.invalidateQueries({ queryKey: ['item-files', id] });
}

// Whether the item open is of the repo: by its id (owner/repo#n) or, for
// another tracker's work (workspace/DEV-12), by the repo it's in.
function openIn(repo: string | undefined): boolean {
  if (!S.sel || !repo) return false;

  return S.sel.startsWith(`${repo}#`) || itemById(S.sel)?.repo === repo;
}

function listenLive() {
  if (live || typeof EventSource === 'undefined') return;
  const stream = new EventSource('/api/events');
  live = stream;
  const again = () => {
    if (S.sel) void loadRuns(S.sel);
    if (S.sel) void queryClient.invalidateQueries({ queryKey: ['exploration', S.sel] });
    // An answer that ended while the stream was cut (#1184).
    void queryClient.invalidateQueries({ queryKey: ['chat'] });
    void refresh();
  };
  stream.addEventListener('command', (event) => {
    const command = JSON.parse((event as MessageEvent<string>).data) as { repo?: string; status?: string };
    if (openIn(command.repo)) void loadRuns(S.sel!);
    // On an exploration PR: what was asked on its findings, and their state.
    if (S.sel && S.sel === `${command.repo}#${(command as { number?: number }).number}`)
      void queryClient.invalidateQueries({ queryKey: ['exploration', S.sel] });
    // One that ended: what it left (the conflicts it solved), on the item open too (#641).
    if (command.status === 'done' || command.status === 'failed') {
      void refresh();
      if (openIn(command.repo)) reloadItem(S.sel!);
    }
  });
  // Something changed on GitHub that the periodic queries saw (#641, #1293):
  // the item open, if it's of that repo. The sidebar, on its next read, or
  // now if ronin merged something (#1171).
  stream.addEventListener('github', (event) => {
    const change = JSON.parse((event as MessageEvent<string>).data) as { repo?: string; merged?: boolean };
    if (change.merged) void refresh();
    void queryClient.invalidateQueries({ queryKey: ['project'] });
    if (openIn(change.repo)) {
      reloadItem(S.sel!);
      // Blocked or taken up again (#1085): ronin says so in its chat, or stops saying it.
      void queryClient.invalidateQueries({ queryKey: ['chat', S.sel!] });
    }
  });
  // The page of an issue or a pull request, shown from what was kept, was
  // read again (#1293): the one open, if it's of that repo.
  stream.addEventListener('page', (event) => {
    const page = JSON.parse((event as MessageEvent<string>).data) as { repo?: string; list?: boolean };
    // Something just done from the dashboard, or taken back: the sidebar too.
    if (page.list) void refresh();
    if (openIn(page.repo)) void loadDetail(S.sel!);
  });
  // What changed in Linear or JIRA (#1293): the issue open, if it's one of them.
  stream.addEventListener('tracker', (event) => {
    const change = JSON.parse((event as MessageEvent<string>).data) as { items?: string[] };
    if (S.sel && change.items?.includes(S.sel)) reloadItem(S.sel);
    void queryClient.invalidateQueries({ queryKey: ['project'] });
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
  // The text of a spec's answer as it's written (#931).
  stream.addEventListener('spec-text', (event) => {
    liveTextArrived(JSON.parse((event as MessageEvent<string>).data) as Parameters<typeof liveTextArrived>[0]);
  });
  // The chat with ronin (#1078): a conversation changed, and the text of an answer as it's written.
  stream.addEventListener('chat', (event) => {
    chatChanged(JSON.parse((event as MessageEvent<string>).data) as Parameters<typeof chatChanged>[0]);
  });
  stream.addEventListener('chat-text', (event) => {
    chatTextArrived(JSON.parse((event as MessageEvent<string>).data) as Parameters<typeof chatTextArrived>[0]);
  });
  // A card of the chat (#1081) changed: its conversation, and the item open once it's done.
  stream.addEventListener('chat-action', (event) => {
    const card = JSON.parse((event as MessageEvent<string>).data) as { conversation?: string; items?: string[]; status?: string };
    // By its items too: the spec's column may have read the issue's chat before its conversation was opened (#1086).
    chatChanged({ conversation: card.conversation, items: card.items });
    if (card.status === 'done' && S.sel) reloadItem(S.sel);
  });
  // A PR's presentation asked, being made or done (#479): Archivos reads it again.
  stream.addEventListener('presentation', () => {
    void queryClient.invalidateQueries({ queryKey: ['item-presentation'] });
  });
  // A PR's findings left, resolved or opened again (#1149): Archivos underlines them again.
  stream.addEventListener('findings', () => {
    void queryClient.invalidateQueries({ queryKey: ['item-findings'] });
  });
  // A change asked of a PR's companion, made, sent or discarded (#898, part 6).
  stream.addEventListener('pr-changes', () => {
    void queryClient.invalidateQueries({ queryKey: ['pr-changes'] });
    // Sent, they're the PR's: its files, without waiting for the next read.
    void queryClient.invalidateQueries({ queryKey: ['item-files'] });
  });
  stream.addEventListener('reconnected', again);
  stream.addEventListener('ready', () => {
    if (lost) again();
    lost = false;
    retryMs = RETRY_FIRST_MS;
  });
  stream.onerror = () => {
    lost = true;
    // A response that isn't the stream (a 502 while the API restarts)
    // closes it for good (#1184): a new one, after a while.
    if (stream.readyState !== CLOSED) return;

    stream.close();
    live = null;
    setTimeout(listenLive, retryMs);
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
  };
}

export async function logout() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  showLogin();
}

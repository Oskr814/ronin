import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { type Item, type MetricsTab, METRICS_PATH, type Page, S, changed } from './store.js';
import { itemById, knowItem } from './items.js';
import { xplRow0, xplPath, xplOfItem, itemPath, itemUrl, loadExplorations } from './explorations.js';
import { look } from './look.js';
import { loadRuns, refresh } from './reading.js';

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

// A tracker's project (#954): an epic, a Linear project, a milestone or a parent issue, by its id (`project:12`).
export function openProject(id: string) {
  const n = /^project:(\d+)$/.exec(id)?.[1];
  if (!n) return;
  toPage('proyecto');
  S.proj = id;
  go(`/proyectos/${n}`);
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

// A slice planned with its detail (#1002) opens its issue in the tracker:
// its detail, its comments and, on its other tab, its PR. One planned
// before opens its PR, as it did.
export function openSliceOf(issue: Item, slice: NonNullable<Item['slices']>[number]) {
  if (!slice.issue) return openSlice(issue, slice.prNumber);
  const id = slice.issue.id;
  if (!itemById(id)) {
    knowItem(id, 'issue', issue.repo);
    const known = S.extra[id];
    if (known) S.extra[id] = { ...known, title: slice.title, url: slice.issue.url } as Item;
  }
  // On its issue's tab, its detail, not on its PR's, as an issue with a PR opens.
  S.doc[id] ??= 'issue';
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
    if (S.whole[id]) S.whole[host] = S.whole[id];
    delete S.whole[id];
    id = host;
  }
  // An item of another workspace (a link, a search): into that one first,
  // since what's read is narrowed to the workspace the page is in (#708).
  const { enterWorkspace, workspaceOfItem } = await import('../workspace.js');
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
  void look(id);
  await loadRuns(id);
}

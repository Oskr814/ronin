import type { Whole } from './whole.js';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import type { ExplorationListRow, ExplorationRow } from '@domains/explorations/board.js';
import { queryClient, EXPLORATIONS_KEY, S, changed } from './store.js';
import { Unauthorized, api, showLogin } from './api.js';
import { itemById, trackerKeyOf } from './items.js';
import { closeExploreNow } from './overlays.js';
import { refresh } from './reading.js';

// ---------- explorations (#155)
// One row per app a repo explores, from the snapshot; the list
// (/api/explorations) adds its exploration PR's findings counted, the last
// run and the next. An app's page is its repo's exploration PR's page (#93),
// headed as the app's; with no PR open, a page of its own until ronin opens one.
export const xplRows = (snap: Snapshot | null = S.snap): ExplorationRow[] => (snap?.exploraciones ?? []) as ExplorationRow[];
export const xplRow0 = (repo: string | null, app: string | null) => xplRows().find((r) => r.repo === repo && r.app === app) ?? null;
export const xplList = () => queryClient.getQueryData<ExplorationListRow[]>(EXPLORATIONS_KEY) ?? null;
const xplListRow = (r: ExplorationRow) => xplList()?.find((x) => x.repo === r.repo && x.app === r.app) ?? null;
export const xplCounts = (r: ExplorationRow) => xplListRow(r)?.fichas ?? null;
export const xplToDecide = () => xplRows().reduce((n, r) => n + (xplCounts(r)?.decidir ?? 0), 0);
export const xplPath = (repo: string, app: string) => `/exploraciones/${repo}/${encodeURIComponent(app)}`;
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
// Its path, with the finding open (?f=), the tab chosen (?tab=) and the file shown whole in Archivos (whole.ts).
export function itemUrl(id: string, { doc, whole }: { doc?: string; whole?: Whole } = { doc: S.doc[id], whole: S.whole[id] }) {
  const query = new URLSearchParams();
  if (S.ficha[id]) query.set('f', S.ficha[id]);
  if (doc) query.set('tab', doc);
  if (doc === 'files' && whole) {
    query.set('file', whole.path);
    query.set('at', whole.sha);
    if (whole.line) query.set('line', String(whole.line));
  }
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

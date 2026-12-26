import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ExplorationListRow, ExplorationRow } from '@domains/explorations/board.js';
import type { Planning } from '@platform/integrations/contract/issues.js';
import type { ItemDetail, ItemRun, ShownRun, Snapshot } from '../api.js';
import { docOf, docTabsOf, hasPreview, headActions, reviewsDraft, type ItemAction } from '../lib/item.js';
import { md } from '../lib/md.js';
import { hasRunFiles, runFilesOf, runFilesQuery, RUN_FILES_EVERY_MS, type RunFilesRead } from '../lib/run-files.js';
import {
  canDo,
  changed,
  commandsKey,
  detailQuery,
  DETAIL_EVERY_MS,
  EXPLORATIONS_KEY,
  follow,
  getVersion,
  itemOf,
  projectColor,
  repoColor,
  knowItem,
  readExplorations,
  runQuery,
  runsQuery,
  S,
  itemCommands,
  saveScope,
  SNAPSHOT_KEY,
  readSnapshot,
  subscribe,
  viewOf,
  xplOfItem,
  xplRows,
  withPagePreview,
  wordsOfRepo,
} from './state.js';
import type { ItemViewMode } from './state.js';
import type { Vocabulary } from '@platform/integrations/registry/vocabulary.js';
import { commonWords, wordsOf, type Words } from '@apps/dashboard/src/lib/words.js';

// What the pages (pages/) read of the shell around them, and what they ask of
// it. They read with hooks: the snapshot and what was read of an item from
// TanStack Query's cache, what the shell has open from its state
// (state.ts). They ask it to go places and to say things through
// `useShell()`; what changes what they show (a tab, a run, the sidebar's
// project) are the shell's own functions, exported here.

export type { ExplorationListRow, ExplorationRow };
export type SnapshotItem = Snapshot['items'][number];
export type { ItemViewMode };
export type { ItemDetail, ItemRun, ShownRun };

// ---------- what the pages ask of the shell
export interface ShellActions {
  // A note at the bottom, with a link to GitHub if there's one.
  toast(message: string, url?: string): void;
  // The session ended: the page logs in again, or says so.
  unauthorized(message: string): void;
  // Opens an item (an issue or a PR) by its key, repo#number; or on one of its runs.
  openItem(key: string): void;
  openRun(key: string, runId: string): void;
  // Opens a section of Ajustes (#174): in Usuarios, one of the team (in
  // Repos, a repo: owner/name), the list's filter, or one of the portal's
  // accounts. Or the portal's accounts.
  openSettings(section: string, login?: string | null, filter?: string | null, account?: string | null, workspace?: string | null): void;
  openPortalAccounts(): void;
  // Hoy, read again (#1438).
  openToday(): void;
  // The dialog of a new issue in a repo, the sidebar's +.
  newIssue(repo: string): void;
  // A tab of Métricas.
  openMetrics(tab: 'trabajo' | 'pedidos' | 'autonomia' | 'suscripcion'): void;
  // A portal request's page, or the list of them.
  openRequest(n: number): void;
  openRequests(): void;
  // One of the person's own conversations in the workspace (#1146): on Hoy, with the chat shown.
  openConversation(id: string): void;
  // A tracker's project (#954), by its id: `project:12`.
  openProject(id: string): void;
  // Reuniones (#62): the list, or a meeting's page.
  openMeetings(): void;
  openMeeting(n: number): void;
  // Exploraciones (#155): the list of the apps, or an app's page (its
  // exploration PR's when it has one).
  openExplorations(): void;
  openExploration(repo: string, app: string): void;
  // Opens Explorar ahora for an app, a dialog the shell opens on top: the
  // item's head opens it too.
  exploreNow(repo: string, app: string): void;
  // ]p and [p: the next or the previous PR of ronin's that waits on a
  // decision, in the sidebar's order.
  movePr(step: 1 | -1): void;
  // The keys' help (?), which the whole dashboard has.
  keysHelp(): void;
}

export const ShellContext = createContext<ShellActions | null>(null);

export function useShell(): ShellActions {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error('página fuera del tablero');
  return shell;
}

// What the pages change of what the shell has open.
export { changed, explored, isSlowLook, railKey, refresh, reread, reviewed, showDoc, showRun, showRuns, undoRailKey, unreviewed } from './state.js';

// ---------- what the pages read
// The shell's state, again each time it changes.
export const useShellVersion = () => useSyncExternalStore(subscribe, getVersion);
const useShellValue = <T>(read: () => T) => useSyncExternalStore(subscribe, read);

// The snapshot as the shell last read it (the sidebar's items, the
// previews, the repos): the shell's query reads it, the pages only look.
export function useSnapshot(): Snapshot {
  return useQuery({ queryKey: SNAPSHOT_KEY, queryFn: readSnapshot, enabled: false }).data!;
}

// Who's looking, and what the session can do in a repo (notas, aprobar,
// acciones, desplegar).
export function useSession() {
  const snap = useSnapshot();
  return {
    me: snap.me,
    portalAdmin: Boolean(snap.portalAdmin),
    repos: snap.repos,
    // The portal's requests the snapshot counts.
    requestsTotal: snap.pedidosTotal ?? 0,
    can: (repo: string, perm: string) => canDo(repo, perm, snap),
    // What a repo's tracker offers to plan with, if it does.
    planning: (repo: string): Planning | null => snap.linear?.find((l) => l.repo === repo)?.planning ?? null,
  };
}

// How a repo's integrations name a change and an issue (#611): «el pull
// request #12» in a repo on GitHub.
export function useWords() {
  const vocabulary = useSnapshot().vocabulary as Record<string, Vocabulary> | undefined;
  return (repo: string): Words => wordsOf(vocabulary?.[repo]);
}

// The words of a page about several repos: the visible ones, unless it says which.
export function useCommonWords(repos?: string[]): Words {
  const snap = useSnapshot();
  const vocabulary = snap.vocabulary as Record<string, Vocabulary> | undefined;
  return commonWords((repos ?? snap.repos).map((repo) => vocabulary?.[repo]));
}

// A repo's color in the sidebar.
export function useRepoColor() {
  const repos = useSnapshot().repos;
  return (repo: string) => repoColor(repo, repos);
}

// Markdown as clean HTML (lib/md.ts), its #123 linked to the repo; and
// whether the sidebar has an item, so a #123 opens it here, not on GitHub.
export function useMarkdown() {
  const snap = useSnapshot();
  return {
    html: (text: string, repo: string) => md(text, repo, { repos: snap.repos, imageHosts: snap.mdImageHosts ?? [] }),
    hasItem: (key: string) => Boolean(itemOf(snap, key)),
  };
}

// The sidebar's Linear project, '' for all of them, and choosing another.
export const useProject = () => useShellValue(() => S.project);
export function setProject(id: string) {
  S.project = id;
  saveScope();
  changed();
}

// A Linear project's color, the same everywhere on the page.
export function useProjectColor() {
  const snap = useSnapshot();
  const qc = useQueryClient();
  return (id: string) => projectColor(id, snap, qc);
}

// The theme, only in this browser.
export function setTheme(theme: 'dark' | 'light') {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem('ronin-theme', theme);
  } catch {
    /* sin storage */
  }
  changed();
}

// What Ajustes shows, as the shell routed it (/ajustes/<sección>[/…]).
export interface SettingsView {
  section: string;
  login: string | null;
  repo: string | null;
  account: string | null;
  // Integraciones, one integration's page (#501): github, claude, gmail.
  integration: string | null;
  // Workspaces, the one open; Integraciones, whose they are (null: the default).
  workspace: string | null;
  // Usuarios' filter, when one was asked for (todos, equipo, portal).
  filter: string | null;
}
export function useSettingsView(): SettingsView {
  useShellVersion();
  const aj = S.aj;
  return { section: aj.sec, login: aj.login, repo: aj.repo, account: aj.cuenta, integration: aj.integration, workspace: aj.workspace, filter: aj.f };
}

// What the shell has open on top of the page (a dialog), when a key comes:
// the page leaves the keys to it.
export const shellLayer = (): 'dialog' | null => (S.newIssue || S.xnow ? 'dialog' : null);

// ---------- an item (#85)
export interface ItemView {
  item: SnapshotItem;
  // Read from GitHub when the item is opened, and again once old.
  detail: { data: ItemDetail | null; error: string | null };
  // Its runs of the last 14 days, newest first; null before they're read.
  runs: ItemRun[] | null;
  // The run shown (runs[runIdx]) once read, with its lines as they come.
  run: ShownRun | null;
  runIdx: number;
  // What its run going on has changed so far (#1345); null without one.
  runFiles: RunFilesRead | null;
  view: ItemViewMode;
  // The page's tabs ([key, label]) and the one shown, once the detail is
  // read.
  tabs: Array<[string, string]>;
  doc: string | null;
  // Its head has the preview's chip (#1082): up, on its way, or had one in the last day.
  preview: boolean;
  // What its head offers on its PR, from the item's list (#1081): Aprobar,
  // Pedir cambios, Mergear, Cerrar. A draft keeps the review panel instead.
  heads: ItemAction[];
  draftReview: boolean;
  // An exploration PR's app (#155), whose page it is.
  exploration: ExplorationRow | null;
}

const detailOf = (q: { data?: ItemDetail; error: Error | null }) => ({ data: q.data ?? null, error: q.error?.message ?? null });

// An item's page: the item, what was read of it, and the run shown,
// followed live while it goes. Null for an item the shell doesn't know.
export function useItem(key: string): ItemView | null {
  const version = useShellVersion();
  const snap = useSnapshot();
  const listedItem = itemOf(snap, key);
  const detail = useQuery({ ...detailQuery(key), enabled: Boolean(listedItem) && listedItem!.kind !== 'other', refetchInterval: DETAIL_EVERY_MS });
  const runs = useQuery({ ...runsQuery(key), enabled: Boolean(listedItem) });
  // What was asked of ronin on it, read with its runs: whether its head has the preview's chip (#518, #1082).
  const commands = useQuery({ queryKey: commandsKey(key), queryFn: async () => itemCommands(key), enabled: false });
  const listed = runs.data ?? (listedItem?.lastRun ? [listedItem.lastRun as ItemRun] : []);
  // While one goes, and once more after, to know that it ended.
  const writing = listed.some((r) => r.state === 'running') || Boolean(runFilesOf(key)?.run);
  const runFiles =
    useQuery({ ...runFilesQuery(key), enabled: Boolean(listedItem) && writing, refetchInterval: writing ? RUN_FILES_EVERY_MS : false }).data ?? null;
  const picked = listed.length ? listed[Math.min(S.runIdx[key] ?? 0, listed.length - 1)]! : null;
  // A preview's agents are one run: the one going on is the one followed.
  const shown = (picked?.group && listed.find((r) => r.group === picked.group && r.state === 'running')) || picked;
  const run = useQuery({ ...runQuery(shown?.runId ?? ''), enabled: Boolean(shown) });
  const read = shown && run.data?.runId === shown.runId ? run.data : null;
  const going = read?.summary.state === 'running';
  const followed = read && going ? { runId: read.runId, from: read.from } : null;
  useEffect(
    () => (followed ? follow(key, followed.runId, followed.from) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, followed?.runId, followed?.from],
  );
  return useMemo(() => {
    if (!listedItem) return null;
    const d = detail.data;
    // Its preview's PR as its page read it: a part's issue's (#1002) isn't in the snapshot's item.
    const item = withPagePreview(listedItem, snap, d?.preview?.prNumber);
    const exploration = xplOfItem(key, xplRows(snap));
    const tabs = d ? docTabsOf(item, d, Boolean(exploration), wordsOfRepo(item.repo), hasRunFiles(runFiles)) : [];
    return {
      item,
      detail: detailOf(detail),
      runs: runs.data ?? null,
      run: read && { runId: read.runId, summary: read.summary, lines: read.lines },
      runIdx: S.runIdx[key] ?? 0,
      runFiles,
      view: viewOf(item),
      tabs,
      doc: docOf(tabs, S.doc[key]),
      preview: hasPreview(item, listed, commands.data ?? []),
      heads: headActions(d),
      draftReview: Boolean(d) && reviewsDraft(item, d!),
      exploration,
    };
    // `detail` and `listed` are read through detail.data, detail.error, runs.data and listedItem.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, snap, key, listedItem, detail.data, detail.error, runs.data, commands.data, read, runFiles]);
}

// An item shown outside of its page (a request's issue or PR, #158): what
// the sidebar has of it, and its detail, read again once old. One the
// sidebar doesn't have is known by its number.
export function useWatchedItem(key: string, kind: 'issue' | 'pr', repo?: string) {
  useShellVersion();
  const snap = useSnapshot();
  useEffect(() => {
    if (itemOf(snap, key)) return;
    knowItem(key, kind, repo);
    changed();
    // Once per item: with `snap`, every change of the sidebar would run it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, kind, repo]);
  const item = itemOf(snap, key);
  const detail = useQuery({ ...detailQuery(key), enabled: Boolean(item), refetchInterval: DETAIL_EVERY_MS });
  return item ? { item, detail: detailOf(detail) } : null;
}

// An item as the sidebar has it.
export const useKnownItem = (key: string): SnapshotItem | undefined => {
  useShellVersion();
  return itemOf(useSnapshot(), key);
};

// The finding an exploration PR's Fichas tab shows (#93), and whether it's
// open (on a phone, over the list): the shell keeps it, since the address
// carries it (?f=). Null before one was picked. The tab reads it when it
// opens, and tells the shell when it changes.
export const fichaOf = (key: string) => ({ ficha: S.ficha[key] ?? null, open: Boolean(S.fichaOpen[key]) });
export { showFicha } from './state.js';

// ---------- explorations (#155)
export interface ExplorationsView {
  rows: ExplorationRow[];
  // What /api/explorations adds to each row, once read, or why it couldn't be.
  list: ExplorationListRow[] | null;
  error: string | null;
  // The apps launched from here, by repo, until the snapshot sees them.
  launched: Record<string, { app: string; at: number }>;
}

// The apps the repos explore, as the snapshot and the list the shell reads
// for the sidebar have them: the same object until either changes.
export function useExplorations(): ExplorationsView {
  const snap = useSnapshot();
  const list = useQuery({ queryKey: EXPLORATIONS_KEY, queryFn: readExplorations, enabled: false });
  const launched = useShellValue(() => S.xpl.launched);
  return useMemo(
    () => ({ rows: xplRows(snap), list: list.data ?? null, error: list.error?.message ?? null, launched }),
    [snap, list.data, list.error, launched],
  );
}

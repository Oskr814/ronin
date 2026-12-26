import type { Whole } from './whole.js';
import type { Report } from '../report/state.js';
import { QueryClient } from '@tanstack/react-query';
import type { ShownRun, Snapshot } from '@apps/dashboard/src/api.js';

// The dashboard's shell (#65): what it has open, the routes, and what reads
// the API for the sidebar and an item's page. What it has open is plain
// state with a version: the shell's components redraw each time it changes
// (useShellVersion), and so do the pages that read it (hooks.ts). What it
// reads goes to TanStack Query's cache, which the pages read too: the
// snapshot, an item's detail and runs, the run shown, the explorations'
// list.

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
export const METRICS_PATH: Record<MetricsTab, string> = {
  trabajo: '/metricas',
  pedidos: '/metricas/pedidos',
  autonomia: '/metricas/autonomia',
  suscripcion: '/metricas/suscripcion',
};

export type Page =
  null | 'pedidos' | 'pedido' | 'reuniones' | 'reunion' | 'despliegues' | 'metricas' | 'exploraciones' | 'exploracion' | 'ajustes' | 'proyecto';
export interface NewIssue {
  repo: string;
  title: string;
  body: string;
  after: string;
  app: string;
  instruction: string;
  projectId: string;
  cycleId: string;
  // The tracker's type (#1022): its default, preselected.
  type: string;
  // What it's delegated with (#1137, lib/run-pick.tsx); null: the workspace's.
  run: { agent: string; level: string } | { agent: string; model: string } | null;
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
// The workspace's conversation it was created from, when it's the person's (#1146).
export const originKey = (id: string) => ['item', id, 'origin'];
export const runKey = (runId: string) => ['run', runId];
export const EXPLORATIONS_KEY = ['explorations'];
// `from`: how many lines the run had when it was read, where its stream starts.
export type ReadRun = ShownRun & { from: number };
// What an item's page shows: its page, a run's transcript or its runs' history (#363).
export type ItemViewMode = 'ficha' | 'tx' | 'history';
export type ChatLayout = 'side' | 'full' | 'hidden';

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
  // Someone with the role Pedidos (#1467): their own page, instead of the dashboard.
  asker: null as { name: string } | null,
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
  // The file each item's Archivos shows whole (whole.ts).
  whole: {} as Record<string, Whole>,
  ficha: {} as Record<string, string>,
  fichaOpen: {} as Record<string, boolean>,
  // The sidebar folded to icons (rail.ts).
  rail: false,
  // The projects folded in it, by id (folded.ts).
  folded: [] as string[],
  // The chat with ronin in the right column (#1078, chat.ts): beside the
  // page, over the whole center or hidden, its width, whether it's shown
  // over the page where it has no room, and the workspace's conversation
  // it shows when no item is open (null: a new one).
  chat: { view: 'side' as ChatLayout, width: 400, over: false, conversation: null as string | null },
  // An error being reported, in the chat's place (shell/report).
  report: null as Report | null,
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
  // A tracker's project open (#954): its id, `project:12`.
  proj: null as string | null,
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

export const MINUTE = MIN;

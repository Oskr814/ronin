import { reducedMotion } from '../lib/motion.js';
import { changed, goHome, queryClient, refresh, S, SNAPSHOT_KEY } from './state.js';

// The workspace the dashboard is in (#708): what the sidebar, Hoy and every
// page show is that workspace's. The server narrows each request to it by a
// cookie (domains/access/workspace-scope.ts), so the page only says which:
// the snapshot answers with the one applied and the person's others.

export const WORKSPACE_COOKIE = 'ronin_workspace';
const YEAR_S = 365 * 24 * 60 * 60;

export interface WorkspaceOption {
  slug: string;
  name: string;
  repos: string[];
}

export const workspaceList = (): WorkspaceOption[] => S.snap?.workspaces?.list ?? [];

export const currentWorkspace = (): WorkspaceOption | null => {
  const scope = S.snap?.workspaces;
  return scope?.list.find((w) => w.slug === scope.current) ?? null;
};

// The workspace of an item's repo, by its id (`owner/name#12`, or a tracker's `<workspace>/ENG-12`).
export function workspaceOfItem(id: string): WorkspaceOption | null {
  const list = workspaceList();
  const tracker = /^([a-z0-9-]+)\/[A-Za-z][A-Za-z0-9_]*-\d+$/.exec(id);
  if (tracker) return list.find((w) => w.slug === tracker[1]) ?? null;
  const repo = id.split('#')[0];
  return list.find((w) => w.repos.includes(repo)) ?? null;
}

// Two letters: the initials of the first two words, or the first two of one.
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2);
  return letters.toUpperCase();
}

// One color per workspace, the same everywhere: the repos' palette, by its place in the list.
export const workspaceColor = (slug: string): string =>
  `var(--repo-${
    Math.max(
      0,
      workspaceList().findIndex((w) => w.slug === slug),
    ) % 4
  })`;

function remember(slug: string): void {
  document.cookie = `${WORKSPACE_COOKIE}=${encodeURIComponent(slug)}; Path=/; Max-Age=${YEAR_S}; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}

// While the next workspace is read, what's on screen fades out (app.css,
// `.shell.switching`), and the new one fades in already in place: never the
// old workspace's Hoy for a moment, nor the new one all at once.
const FADE_MS = 150;
let switching = false;
export const switchingWorkspace = () => switching;

const faded = () => new Promise<void>((done) => setTimeout(done, reducedMotion() ? 0 : FADE_MS));

// Into another workspace: what was read of the one before goes, the open
// tabs of other workspaces close, and the snapshot is read again. `stay`:
// an item of that workspace is opening (a link), so the page stays on it;
// chosen from the menu, it goes to Hoy.
export async function enterWorkspace(slug: string, { stay = false }: { stay?: boolean } = {}): Promise<void> {
  if (slug === S.snap?.workspaces?.current) return;
  const target = workspaceList().find((w) => w.slug === slug);
  if (!target) return;
  remember(slug);
  switching = true;
  changed();
  const inside = (id: string) => workspaceOfItem(id)?.slug === slug;
  S.open = S.open.filter(inside);
  S.pinned = S.pinned.filter(inside);
  S.extra = {};
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== SNAPSHOT_KEY[0] });
  try {
    await Promise.all([refresh(), faded()]);
    if (!stay) goHome();
  } finally {
    switching = false;
    changed();
  }
}

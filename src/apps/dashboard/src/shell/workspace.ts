import { reducedMotion } from '../lib/motion.js';
import type { Snapshot } from '../api.js';
import { changed, queryClient, readSnapshot, refresh, S, SNAPSHOT_KEY, toHome } from './state.js';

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
  // The slugs it had before (#662).
  aliases?: string[];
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
  if (tracker) return list.find((w) => w.slug === tracker[1]) ?? list.find((w) => w.aliases?.includes(tracker[1])) ?? null;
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

// A cookie with a slug the workspace had before (#662): the server still
// finds it by that one, and the cookie takes the slug it has now.
export function followRenamedWorkspace(): void {
  const current = S.snap?.workspaces?.current;
  const asked = document.cookie
    .split(';')
    .map((part) => part.trim().split('='))
    .find(([name]) => name === WORKSPACE_COOKIE)?.[1];
  if (!current || !asked || decodeURIComponent(asked) === current) return;
  if (currentWorkspace()?.aliases?.includes(decodeURIComponent(asked))) remember(current);
}

function remember(slug: string): void {
  document.cookie = `${WORKSPACE_COOKIE}=${encodeURIComponent(slug)}; Path=/; Max-Age=${YEAR_S}; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}

// The change itself (app.css, `html.ws-change`): one view transition. The
// old workspace is captured as it is, the next one is read meanwhile (the
// screen holds still), and then the sidebar's list, the center and the
// panel go: the old content leaves up, quickly, and the new one rises into
// place, each a beat after the one before. Without view transitions, or
// with less motion asked for, it changes at once.
type Transitioning = Document & { startViewTransition?: (update: () => Promise<void>) => { finished: Promise<void> } };

// React and the snapshot's query render a moment later: the new state is captured after that.
const rendered = () => new Promise<void>((done) => setTimeout(() => setTimeout(done, 0), 0));

async function transition(update: () => Promise<void>): Promise<void> {
  const doc = document as Transitioning;
  if (!doc.startViewTransition || reducedMotion()) return update();
  const root = document.documentElement;
  root.classList.add('ws-change');
  let done = false;
  try {
    await doc.startViewTransition(async () => {
      await update();
      done = true;
      await rendered();
    }).finished;
  } catch {
    // Skipped (the tab hidden, another transition): the change is made all the same.
    if (!done) await update();
  } finally {
    root.classList.remove('ws-change');
  }
}

// Into another workspace: what was read of the one before goes, the open
// tabs of other workspaces close, and the snapshot is the new one's. `stay`:
// an item of that workspace is opening (a link), so the page stays on it;
// chosen from the menu, it goes to Hoy.
export async function enterWorkspace(slug: string, { stay = false }: { stay?: boolean } = {}): Promise<void> {
  if (slug === S.snap?.workspaces?.current) return;
  const target = workspaceList().find((w) => w.slug === slug);
  if (!target) return;
  remember(slug);
  await transition(async () => {
    const next: Snapshot | null = await readSnapshot().catch(() => null);
    const inside = (id: string) => workspaceOfItem(id)?.slug === slug;
    S.open = S.open.filter(inside);
    S.pinned = S.pinned.filter(inside);
    S.extra = {};
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== SNAPSHOT_KEY[0] });
    if (next) queryClient.setQueryData(SNAPSHOT_KEY, next);
    else void refresh();
    if (stay) changed();
    else toHome();
  });
}

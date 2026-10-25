import type { PortalUser } from '../portal/accounts.js';
import type { PortalApp } from '../portal/apps.js';
import { listRequests, type PortalRequest } from '../portal/requests.js';
import { listDeploys, type DeployRecord } from '../deploys/store.js';
import { listUpdates, SECTIONS, type UpdateEntry, type UpdateSection } from './store.js';

// What a person sees in Novedades (#462), in the old changelog's format: each
// update that's live, whole, with a badge per app, its headline and
// description, and its changes by section with their screenshots — for
// anyone with access to at least one of its apps. An update whose entry
// isn't written (or couldn't be) shows the requests it carried. What they
// asked for is marked as theirs. A release from before Novedades has an
// empty entry (migration 0015) and isn't shown: Novedades starts after it.

export interface UpdateView {
  repo: string;
  tag: string;
  // When it went live.
  at: string;
  // Written by the write-update run, or only the requests it carried.
  written: boolean;
  title: string;
  description?: string;
  apps: Array<{ app: string; name: string; color: string }>;
  sections: Array<{
    section: UpdateSection;
    items: Array<{ title: string; text?: string; app: string; mine: boolean; images: string[] }>;
  }>;
  // How many of its items are theirs.
  mine: number;
}

// Each app's badge color, by its place in the repo's portal apps: the same
// app keeps its color everywhere.
const COLORS = ['#7c3aed', '#2563eb', '#059669', '#d97706', '#db2777', '#0891b2'];

export const imageUrl = (repo: string, tag: string, file: string) => `/api/portal/updates/${repo}/${encodeURIComponent(tag)}/images/${encodeURIComponent(file)}`;

const live = (d: DeployRecord) => d.state === 'deployed' && !d.prerelease;

// Theirs: the request of the item's PR, or the big request of an issue it names.
function isMine(pr: number | null, entry: UpdateEntry, mine: PortalRequest[]): boolean {
  if (pr === null) return false;
  const issues = entry.prIssues[pr] ?? [];
  return mine.some((r) => r.pr === pr || (r.issue !== undefined && issues.includes(r.issue.number)));
}

function viewOf(record: DeployRecord, entry: UpdateEntry | undefined, granted: PortalApp[], all: PortalApp[], requests: PortalRequest[], user: PortalUser): UpdateView | null {
  const repoApps = all.filter((a) => a.repo === record.repo);
  const badge = (app: string) => {
    const i = repoApps.findIndex((a) => a.app === app);
    return { app, name: repoApps[i]?.name ?? app, color: COLORS[Math.max(i, 0) % COLORS.length] };
  };
  if (entry?.state === 'ready' && !entry.items.length) return null;
  const mine = requests.filter((r) => r.userId === user.id && r.repo === record.repo);
  const written = entry?.state === 'ready' && entry.items.length > 0;
  let items: Array<UpdateView['sections'][number]['items'][number] & { section: UpdateSection }>;
  let title: string;
  let description: string | undefined;
  if (written) {
    items = entry.items.map((i) => ({
      title: i.title, text: i.text, app: i.app, section: i.section ?? 'nuevo', mine: isMine(i.pr, entry, mine),
      images: (i.images ?? []).map((file) => imageUrl(record.repo, record.tag, file)),
    }));
    // An entry from before the old changelog's format: its first item and its summaries.
    title = entry.title ?? entry.items[0].title;
    description = entry.description ?? (Object.values(entry.summaries ?? {}).join(' ') || undefined);
  } else {
    const carried = requests.filter((r) => r.repo === record.repo && r.deployed?.tag === record.tag);
    items = carried.map((r) => ({ title: r.title, app: r.app, section: 'nuevo' as const, mine: r.userId === user.id, images: [] }));
    title = `Actualización ${record.tag}`;
    description = items.length ? 'Trae estos pedidos del portal.' : undefined;
  }
  const apps = [...new Set(items.map((i) => i.app))];
  // Theirs to see: at least one of its apps.
  if (!apps.some((app) => granted.some((g) => g.repo === record.repo && g.app === app))) return null;
  return {
    repo: record.repo,
    tag: record.tag,
    at: record.endedAt ?? record.at,
    written,
    title,
    ...(description ? { description } : {}),
    apps: apps.map(badge),
    sections: SECTIONS.map((section) => ({ section, items: items.filter((i) => i.section === section).map(({ section: _s, ...i }) => i) })).filter((s) => s.items.length),
    mine: items.filter((i) => i.mine).length,
  };
}

// Newest first. `all`: every app of the portal, for the badges of the apps
// they can't see.
export async function updatesFor(user: PortalUser, granted: PortalApp[], all: PortalApp[] = granted): Promise<UpdateView[]> {
  const repos = [...new Set(granted.map((a) => a.repo))];
  if (!repos.length) return [];
  const [records, entries, requests] = await Promise.all([
    Promise.all(repos.map((repo) => listDeploys(repo))).then((lists) => lists.flat().filter(live)),
    listUpdates(repos),
    listRequests(),
  ]);
  const entryOf = (d: DeployRecord) => entries.find((e) => e.repo === d.repo && e.tag === d.tag);
  return records
    .map((d) => viewOf(d, entryOf(d), granted, all, requests, user))
    .filter((v): v is UpdateView => v !== null)
    .sort((a, b) => b.at.localeCompare(a.at));
}

// How many came out since they last opened Novedades (or, never opened,
// since the account was made): the count beside it in the portal.
export async function unreadUpdates(user: PortalUser, apps: PortalApp[]): Promise<number> {
  const since = user.updatesSeenAt ?? user.createdAt;
  return (await updatesFor(user, apps)).filter((u) => u.at > since).length;
}

export async function updateFor(user: PortalUser, granted: PortalApp[], repo: string, tag: string, all: PortalApp[] = granted): Promise<UpdateView | null> {
  return (await updatesFor(user, granted.filter((a) => a.repo === repo), all)).find((v) => v.tag === tag) ?? null;
}

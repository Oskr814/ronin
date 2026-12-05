import type { PortalUser } from '@domains/access/types.js';
import { listRequestRecords } from '@domains/model/requests/read.js';
import type { RequestRecord } from '@domains/model/requests/types.js';
import { listDeploys } from '../store.js';
import type { DeployRecord } from '@domains/deploys/types.js';
import { listUpdates, SECTIONS } from './store.js';
import type { UpdateEntry } from './types.js';

// What a person sees in Novedades (#462): one list of the changes that went
// live lately, newest first, without the releases' numbers or pages. Each
// change says its app, whether it's a fix, and whether it's theirs, with its
// screenshots. A release is theirs to see, whole, when it touches one of
// their apps. Its changes are the entry the write-update run wrote, or,
// without one (not written yet, or it couldn't be), the requests it carried,
// as the model keeps them (#838).
// A release from before Novedades has an empty entry (migration 0015) and
// isn't shown.

// An app of the portal, as the person's grants and the badges name it.
export interface PortalApp {
  repo: string;
  app: string;
  name: string;
}

export interface ChangeView {
  // The release it came in: where the email's link takes them.
  repo: string;
  tag: string;
  // When it went live.
  at: string;
  app: { app: string; name: string; color: string };
  title: string;
  text?: string;
  fix: boolean;
  mine: boolean;
  images: string[];
}

// The last two weeks, and never fewer than the last few changes: what came
// before drops off on its own.
export const WINDOW_DAYS = 14;
export const MIN_CHANGES = 15;

// Each app's badge color, by its place in the repo's portal apps: the same
// app keeps its color everywhere.
const COLORS = ['#7c3aed', '#2563eb', '#059669', '#d97706', '#db2777', '#0891b2'];

export const imageUrl = (repo: string, tag: string, file: string) =>
  `/api/portal/updates/${repo}/${encodeURIComponent(tag)}/images/${encodeURIComponent(file)}`;

const live = (d: DeployRecord) => d.state === 'deployed' && !d.prerelease;

// Theirs: the request of the item's PR, or the big request of an issue it names.
function isMine(pr: number | null, entry: UpdateEntry, mine: RequestRecord[]): boolean {
  if (pr === null) return false;
  const issues = entry.prIssues[pr] ?? [];
  return mine.some((r) => r.pr === pr || (r.issue !== undefined && issues.includes(r.issue.number)));
}

function changesOf(
  record: DeployRecord,
  entry: UpdateEntry | undefined,
  granted: PortalApp[],
  all: PortalApp[],
  requests: RequestRecord[],
  user: PortalUser,
): ChangeView[] {
  if (entry?.state === 'ready' && !entry.items.length) return [];
  const repoApps = all.filter((a) => a.repo === record.repo);
  const badge = (app: string) => {
    const i = repoApps.findIndex((a) => a.app === app);
    return { app, name: repoApps[i]?.name ?? app, color: COLORS[Math.max(i, 0) % COLORS.length] };
  };
  const at = record.endedAt ?? record.at;
  const base = { repo: record.repo, tag: record.tag, at };
  let changes: ChangeView[];
  if (entry?.state === 'ready') {
    const mine = requests.filter((r) => r.userId === user.id && r.repo === record.repo);
    const order = (s?: string) => SECTIONS.indexOf((s ?? 'nuevo') as never);
    changes = [...entry.items]
      .sort((a, b) => order(a.section) - order(b.section))
      .map((i) => ({
        ...base,
        app: badge(i.app),
        title: i.title,
        ...(i.text ? { text: i.text } : {}),
        fix: i.section === 'correcciones',
        mine: isMine(i.pr, entry, mine),
        images: (i.images ?? []).map((file) => imageUrl(record.repo, record.tag, file)),
      }));
  } else {
    changes = requests
      .filter((r) => r.repo === record.repo && r.deployed?.tag === record.tag)
      .map((r) => ({ ...base, app: badge(r.app), title: r.title, fix: false, mine: r.userId === user.id, images: [] }));
  }
  // Theirs to see, whole: at least one of its apps.
  return changes.some((c) => granted.some((g) => g.repo === record.repo && g.app === c.app.app)) ? changes : [];
}

// Every change of the releases they can see, newest first. `all`: every app
// of the portal, for the badges of the apps they can't see.
async function allChanges(user: PortalUser, granted: PortalApp[], all: PortalApp[]): Promise<ChangeView[]> {
  const repos = [...new Set(granted.map((a) => a.repo))];
  if (!repos.length) return [];
  const [records, entries, requests] = await Promise.all([
    Promise.all(repos.map((repo) => listDeploys(repo))).then((lists) => lists.flat().filter(live)),
    listUpdates(repos),
    listRequestRecords(repos),
  ]);
  const entryOf = (d: DeployRecord) => entries.find((e) => e.repo === d.repo && e.tag === d.tag);
  return records.sort((a, b) => (b.endedAt ?? b.at).localeCompare(a.endedAt ?? a.at)).flatMap((d) => changesOf(d, entryOf(d), granted, all, requests, user));
}

// What Novedades shows: the last WINDOW_DAYS, or the last MIN_CHANGES if
// fewer came out in them.
export async function changesFor(user: PortalUser, granted: PortalApp[], all: PortalApp[] = granted, now = new Date()): Promise<ChangeView[]> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000).toISOString();
  return (await allChanges(user, granted, all)).filter((c, i) => c.at >= since || i < MIN_CHANGES);
}

// How many changes came out since they last opened Novedades (or, never
// opened, since the account was made): the count beside it in the portal.
export async function unreadUpdates(user: PortalUser, apps: PortalApp[]): Promise<number> {
  const since = user.updatesSeenAt ?? user.createdAt;
  return (await changesFor(user, apps)).filter((c) => c.at > since).length;
}

// Whether they can see a release: its screenshots are theirs to open.
export async function canSeeRelease(user: PortalUser, granted: PortalApp[], repo: string, tag: string): Promise<boolean> {
  return (
    await allChanges(
      user,
      granted.filter((a) => a.repo === repo),
      granted,
    )
  ).some((c) => c.tag === tag);
}

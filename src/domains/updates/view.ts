import type { PortalUser } from '../portal/accounts.js';
import type { PortalApp } from '../portal/apps.js';
import { listRequests, type PortalRequest } from '../portal/requests.js';
import { listDeploys, type DeployRecord } from '../deploys/store.js';
import { listUpdates, type UpdateEntry } from './store.js';

// What a person sees in Novedades (#462): the updates that are live, of the
// apps they can see, with only those apps' part. An update whose entry isn't
// written (or couldn't be) shows the requests it carried. What they asked
// for is marked as theirs.

export interface UpdateView {
  repo: string;
  tag: string;
  // When it went live.
  at: string;
  // Written by the write-update run, or only the requests it carried.
  written: boolean;
  apps: Array<{
    app: string;
    name: string;
    summary?: string;
    items: Array<{ title: string; text?: string; mine: boolean }>;
  }>;
  // How many of its items are theirs.
  mine: number;
}

const live = (d: DeployRecord) => d.state === 'deployed' && !d.prerelease;

// Theirs: the request of the item's PR, or the big request of an issue it names.
function isMine(item: { pr: number | null }, entry: UpdateEntry, mine: PortalRequest[]): boolean {
  if (item.pr === null) return false;
  const issues = entry.prIssues[item.pr] ?? [];
  return mine.some((r) => r.pr === item.pr || (r.issue !== undefined && issues.includes(r.issue.number)));
}

function viewOf(record: DeployRecord, entry: UpdateEntry | undefined, apps: PortalApp[], requests: PortalRequest[], user: PortalUser): UpdateView | null {
  const theirApps = apps.filter((a) => a.repo === record.repo);
  const mine = requests.filter((r) => r.userId === user.id && r.repo === record.repo);
  const parts: UpdateView['apps'] = [];
  if (entry?.state === 'ready') {
    for (const a of theirApps) {
      const items = entry.items.filter((i) => i.app === a.app).map((i) => ({ title: i.title, text: i.text, mine: isMine(i, entry, mine) }));
      if (items.length) parts.push({ app: a.app, name: a.name, ...(entry.summaries[a.app] ? { summary: entry.summaries[a.app] } : {}), items });
    }
  } else {
    const carried = requests.filter((r) => r.repo === record.repo && r.deployed?.tag === record.tag);
    for (const a of theirApps) {
      const items = carried.filter((r) => r.app === a.app).map((r) => ({ title: r.title, mine: r.userId === user.id }));
      if (items.length) parts.push({ app: a.app, name: a.name, items });
    }
  }
  if (!parts.length) return null;
  return {
    repo: record.repo,
    tag: record.tag,
    at: record.endedAt ?? record.at,
    written: entry?.state === 'ready',
    apps: parts,
    mine: parts.reduce((n, p) => n + p.items.filter((i) => i.mine).length, 0),
  };
}

// Newest first.
export async function updatesFor(user: PortalUser, apps: PortalApp[]): Promise<UpdateView[]> {
  const repos = [...new Set(apps.map((a) => a.repo))];
  if (!repos.length) return [];
  const [records, entries, requests] = await Promise.all([
    Promise.all(repos.map((repo) => listDeploys(repo))).then((all) => all.flat().filter(live)),
    listUpdates(repos),
    listRequests(),
  ]);
  const entryOf = (d: DeployRecord) => entries.find((e) => e.repo === d.repo && e.tag === d.tag);
  return records
    .map((d) => viewOf(d, entryOf(d), apps, requests, user))
    .filter((v): v is UpdateView => v !== null)
    .sort((a, b) => b.at.localeCompare(a.at));
}

// How many came out since they last opened Novedades (or, never opened,
// since the account was made): the count beside it in the portal.
export async function unreadUpdates(user: PortalUser, apps: PortalApp[]): Promise<number> {
  const since = user.updatesSeenAt ?? user.createdAt;
  return (await updatesFor(user, apps)).filter((u) => u.at > since).length;
}

export async function updateFor(user: PortalUser, apps: PortalApp[], repo: string, tag: string): Promise<UpdateView | null> {
  return (await updatesFor(user, apps.filter((a) => a.repo === repo))).find((v) => v.tag === tag) ?? null;
}

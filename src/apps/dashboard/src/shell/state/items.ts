import type { ItemCommand, ItemDetail, ItemRun, Snapshot } from '@apps/dashboard/src/api.js';
import { docOf as docShown, docTabsOf } from '@apps/dashboard/src/lib/item.js';
import { md as markdown } from '@apps/dashboard/src/lib/md.js';
import { commonWords, wordsOf, type Words } from '@apps/dashboard/src/lib/words.js';
import type { Vocabulary } from '@platform/integrations/registry/vocabulary.js';
import type { CodeCapabilities } from '@platform/integrations/contract/code.js';
import { type Item, queryClient, detailKey, runsKey, commandsKey, S, changed } from './store.js';
import { hasRunFiles, runFilesOf } from '@apps/dashboard/src/lib/run-files.js';
import { api } from './api.js';
import { xplOfItem } from './explorations.js';

// ---------- items

// What the session can do in a repo (#174): the server says it per repo; an
// admin does everything. The server refuses anyway, this only hides it.
export function canDo(repo: string, perm: string, snap = S.snap): boolean {
  if (snap?.access.admin) return true;
  const entry = snap?.access.repos.find((r) => r.repo === repo) as { perms?: Record<string, boolean> } | undefined;
  if (!entry) return false;
  return entry.perms ? entry.perms[perm] : perm !== 'desplegar';
}

export const repoColor = (repo: string, repos = S.snap?.repos ?? []) => `var(--repo-${Math.max(0, repos.indexOf(repo)) % 4})`;
export const repoShort = (repo: string) => repo.split('/')[1] ?? repo;
// An item of the snapshot's, or one opened by its number (S.extra).
export function itemOf(snap: Snapshot | null | undefined, id: string | null): Item | undefined {
  if (!id) return undefined;
  const listed = snap?.items.find((item) => item.id === id);
  if (listed) return listed;

  const extra = S.extra[id];
  if (!extra || extra.kind !== 'pr') return extra;

  return withPreview(extra, snap);
}

// A PR opened by its number (a slice's, openSlice) isn't an item of the
// snapshot's, so it doesn't bring its preview: it takes it from the
// snapshot's previews, the same one while the snapshot doesn't change.
// `pr`: the PR whose preview it shows, the item's own by default.
const previewed = new WeakMap<object, Item>();
function withPreview(extra: Item, snap: Snapshot | null | undefined, pr = extra.number): Item {
  const preview = pr === undefined ? undefined : snap?.previews.find((p) => p.repo === extra.repo && p.prNumber === pr);
  if (!preview) return extra;

  const known = previewed.get(preview);
  if (known?.id === extra.id) return known;

  const item = { ...extra, preview } as Item;
  previewed.set(preview, item);

  return item;
}

// An item whose page reads its preview's PR (a part's tracker issue, #1002,
// opened from its project or its spec): the snapshot doesn't list it, so it
// takes that PR's preview from the snapshot's previews.
export const withPagePreview = (item: Item, snap: Snapshot | null | undefined, pr: number | undefined): Item =>
  item.preview || pr === undefined ? item : withPreview(item, snap, pr);
export const itemById = (id: string | null): Item | undefined => itemOf(S.snap, id);
// The repo of a tracker's issue the snapshot has: a part of one of its
// items' specs (#1002), or an issue or spec of one of its projects.
export function repoInSnapshot(snap: Snapshot | null | undefined, id: string): string | undefined {
  const owner = snap?.items?.find((item) => item.slices?.some((slice) => slice.issue?.id === id));
  if (owner) return owner.repo;

  return snap?.projects?.find((p) => p.issues.some((i) => i.item === id) || p.specs.some((s) => s.item === id))?.repo;
}

// Not in the sidebar (a team issue nobody took, a closed one): known by its number.
// Another tracker's work the sidebar doesn't have (a done one, opened from
// its request, from Siguiendo or from a link): by its id, in `repo` when
// it's known, in the snapshot's or, until its page reads the one the model
// has (readDetail), in its workspace's first repo; the server finds it by
// the id anyway.
export function knowItem(id: string, kind: 'issue' | 'pr', repo?: string) {
  if (itemById(id)) return;
  const n = /^(.+)#(\d+)$/.exec(id);
  if (n) {
    S.extra[id] = { id, repo: n[1], number: Number(n[2]), kind, title: `#${n[2]}`, status: 'open', runs: 0, listed: false } as unknown as Item;
    return;
  }
  const work = /^([a-z0-9-]+)\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(id);
  const home = work && S.snap?.workspaces?.list.find((w) => w.slug === work[1] || w.aliases?.includes(work[1]));
  const where = repo ?? repoInSnapshot(S.snap, id) ?? home?.repos[0] ?? S.snap?.repos[0];
  if (work && where) S.extra[id] = { id, repo: where, key: work[2], kind: 'issue', title: work[2], status: 'open', runs: 0, listed: false } as unknown as Item;
}
// The open issues of a workspace's other tracker that ronin doesn't have
// yet (#501, B6d), for the sidebar. Each is an item too (#699), known as
// one opened by its number is: by the id it keeps once delegated
// (`<workspace>/ENG-12`), in its workspace's first repo, so its page opens
// like a GitHub issue nobody took.
export interface TrackerIssue {
  id: string;
  key: string;
  title: string;
  url: string;
  updatedAt: string;
}
export interface TrackerQueue {
  workspace: string;
  name: string;
  label: string;
  repos: string[];
  issues: TrackerIssue[];
  // What a new issue can be created as (#1022), where the tracker has types.
  types?: Array<{ id: string; name: string; default: boolean }>;
}
export const TRACKER_KEY = ['tracker'];
export const trackerItemId = (queue: TrackerQueue, issue: TrackerIssue) => `${queue.workspace}/${issue.key}`;
// The key of another tracker's item (ENG-12) from its id, null for a repo's.
// The workspace's other tracker of a repo the person can act on, as the
// sidebar last read it: where its new issues are created. Null for GitHub Issues.
export const trackerOfRepo = (repo: string): TrackerQueue | null =>
  queryClient.getQueryData<{ queues: TrackerQueue[] }>(TRACKER_KEY)?.queues.find((q) => q.repos.includes(repo)) ?? null;
export const trackerKeyOf = (id: string): string | null => /^[a-z0-9-]+\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(id)?.[1] ?? null;

export async function readTracker(): Promise<{ queues: TrackerQueue[] }> {
  const read = await api<{ queues: TrackerQueue[] }>('/api/tracker');
  let added = false;
  for (const queue of read.queues)
    for (const issue of queue.issues) {
      const id = trackerItemId(queue, issue);
      if (S.extra[id]?.title === issue.title) continue;
      S.extra[id] = {
        id,
        repo: queue.repos[0],
        key: issue.key,
        kind: 'issue',
        title: issue.title,
        url: issue.url,
        status: 'open',
        runs: 0,
        listed: false,
      } as unknown as Item;
      added = true;
    }
  if (added) changed();
  return read;
}

export const safeRepo = (repo: string) => /^[\w.-]+\/[\w.-]+$/.test(repo);
export const md = (text: string, repo: string) => markdown(text, repo, { repos: S.snap?.repos ?? [], imageHosts: S.snap?.mdImageHosts ?? [] });

// ---------- Linear (#101)
export const linearRepos = () => S.snap?.linear ?? [];
export const currentCycleOf = (repo: string) => linearRepos().find((l) => l.repo === repo)?.cycle ?? null;
// A project's color follows the project, never its rank: the projects known
// to the page in name order, the first four with a color each, the rest gray.
export function projectColor(id: string, snap = S.snap, qc = queryClient): string {
  const names = new Map<string, string>();
  for (const item of snap?.items ?? []) if (item.linear?.project) names.set(item.linear.project.id, item.linear.project.name);
  const today = qc.getQueryData<{ cycles: Array<{ issues: Array<{ project?: { id: string; name: string } | null }> }> }>(['today']);
  for (const c of today?.cycles ?? []) for (const i of c.issues) if (i.project) names.set(i.project.id, i.project.name);
  const order = [...names].sort((a, b) => a[1].localeCompare(b[1], 'es')).map(([pid]) => pid);
  const k = order.indexOf(id);
  return k >= 0 && k < 4 ? `var(--proj-${k})` : 'var(--proj-other)';
}
export const inScope = (item: Item) => (S.scope !== 'cycle' || item.linear?.cycle?.current) && (!S.project || item.linear?.project?.id === S.project);

// ---------- an item's page (#85)
// What was read of an item, from the cache.
export const detailOf = (id: string) => queryClient.getQueryData<ItemDetail>(detailKey(id));
export const runsRead = (id: string) => queryClient.getQueryData<ItemRun[]>(runsKey(id));
// What was asked of ronin on it from the tablero, newest first: read with its runs.
export const itemCommands = (id: string): ItemCommand[] => queryClient.getQueryData<ItemCommand[]>(commandsKey(id)) ?? [];
// The item's runs: the ones read, or its last one until they are.
export const itemRuns = (item: Item): ItemRun[] => runsRead(item.id) ?? (item.lastRun ? [item.lastRun as ItemRun] : []);
// The item's page by default; the transcript for what has no page (a release's entry in Novedades).
export const viewOf = (item: Item) => S.view[item.id] ?? (item.kind === 'other' ? 'tx' : 'ficha');
// The tab its page shows, once its detail is read.
export function docOf(item: Item): string | null {
  const d = detailOf(item.id);
  return d ? docShown(docTabsOf(item, d, Boolean(xplOfItem(item.id)), wordsOfRepo(item.repo), hasRunFiles(runFilesOf(item.id))), S.doc[item.id]) : null;
}

// How a repo's integrations name a change and an issue (#611), from the
// snapshot: the words of plain functions, outside React (shell/hooks.ts has
// the components').
const vocabularyOf = (repo: string) => (S.snap?.vocabulary as Record<string, Vocabulary> | undefined)?.[repo];
export const wordsOfRepo = (repo: string): Words => wordsOf(vocabularyOf(repo));
export const commonWordsOfSnap = (): Words => commonWords((S.snap?.repos ?? []).map(vocabularyOf));

// What a repo's code integration can do (#970), from the snapshot; without
// it (an older API, an integration not built yet), GitHub's: everything.
export const capabilitiesOfRepo = (repo: string, snap = S.snap): Partial<CodeCapabilities> =>
  (snap?.capabilities as Record<string, CodeCapabilities> | undefined)?.[repo] ?? {};

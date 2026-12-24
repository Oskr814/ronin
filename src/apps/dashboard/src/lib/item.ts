import type { ItemCommand, ItemDetail, ItemRun, Snapshot } from '../api.js';
import { DAY_MS } from './format.js';
import { capital, wordsOf, type Words } from './words.js';

// What an item's page shows, worked out from what was read of it: the
// shell (the center's width) and the page (pages/item)
// ask the same.

type Item = Snapshot['items'][number];

// A login as GitHub's APIs write it: a GitHub App's bot is `<slug>[bot]`,
// `<slug>` or `app/<slug>` (#610; integrations/contract/login.ts on the server).
const loginKey = (login: string | null | undefined) =>
  (login ?? '')
    .trim()
    .toLowerCase()
    .replace(/^app\//, '')
    .replace(/\[bot\]$/, '');
export const sameLogin = (a: string | null | undefined, b: string | null | undefined) => loginKey(a) !== '' && loginKey(a) === loginKey(b);

// The page's tabs ([key, label]). `app`: an exploration PR that's its app's
// page (#155), with the app's runs and inventory; any other has its own
// runs in Corridas (#1078). Its preview is a chip of the head (#1082), not
// a tab. `w`: the words of the item's repo, for its change's tab (#611).
// `run`: a run going on has files to show (#1345), so there's Archivos too.
export function docTabsOf(item: Item, d: ItemDetail | undefined, app: boolean, w: Words = wordsOf(undefined), run = false): Array<[string, string]> {
  const tabs = ownTabs(item, d, app, w);
  if (!run || tabs.some(([k]) => k === 'files')) return tabs;

  const at = tabs.findIndex(([k]) => k === 'corridas');

  return at < 0 ? tabs : [...tabs.slice(0, at), ['files', 'Archivos'], ...tabs.slice(at)];
}

function ownTabs(item: Item, d: ItemDetail | undefined, app: boolean, w: Words): Array<[string, string]> {
  const last: Array<[string, string]> = d?.exploration && app ? [] : [['corridas', 'Corridas']];
  // Archivos: the PR's "Files changed" (#111), an issue's moving PR's.
  // An issue with a PR opens on the PR, what it delivers.
  // Without an issue or a work to show (a change of a work of a tracker the
  // workspace no longer uses, #1001), the page has no Issue tab.
  // An issue with a spec opens on its draft (#1086), going on or approved;
  // its conversation is the column's. One stopped deleted its draft.
  const specked = (d?.spec && d.spec.outcome !== 'stopped') || item.spec;
  const spec: Array<[string, string]> = item.kind === 'issue' && specked ? [['spec', 'Spec']] : [];
  // A spec in ronin (#1141) is its page: its text, its files with their
  // versions and its runs. Its parts' pull requests are their parts' pages;
  // with one part, its pull request is reviewed here, as before.
  if (spec.length && specOwnFiles(item, d)) return [...spec, ['files', 'Archivos'], ...last];
  // A spec with parts (#1231) is the spec: each part's PR, its files and its preview are its part's page.
  if (spec.length && (item.slices?.length ?? 0) > 1)
    return [...spec, ...(d?.issue || d?.work || !d?.pr ? [['issue', 'Issue'] as [string, string]] : []), ...last];
  if (item.kind === 'issue')
    return d?.pr
      ? [
          ...spec,
          ...changeTabs(d.pr.number, d.linked ?? [], w),
          ...(d.issue || d.work ? [['issue', 'Issue'] as [string, string]] : []),
          ['files', 'Archivos'],
          ...last,
        ]
      : item.spec
        ? // A spec being talked over (#772): its draft, before it has a pull request.
          [...spec, ['issue', 'Issue'], ['files', 'Archivos'], ...last]
        : [...spec, ['issue', 'Issue'], ...last];
  // An exploration PR opens on its findings, to review them (#93).
  const xpl: Array<[string, string]> =
    d?.exploration && app
      ? [
          ['corridas', 'Corridas'],
          ['inventario', 'Inventario'],
        ]
      : [];
  return [
    ...(d?.exploration ? [['fichas', 'Fichas'] as [string, string]] : []),
    ...xpl,
    ['pr', 'Descripción'],
    ...(d?.issue ? [['issue', `Issue #${d.issue.number}`] as [string, string]] : []),
    ['files', 'Archivos'],
    ...last,
  ];
}

// Its changes' tabs: the one it opens on (`pr`), then one per change
// linked by hand, open or merged (#956); from the fourth, a single tab with
// the list (`prs`).
export const MAX_CHANGE_TABS = 3;
function changeTabs(moving: number, linked: Array<{ number: number; state: string }>, w: Words): Array<[string, string]> {
  const shown = linked.filter((p) => p.state !== 'closed');
  if (shown.length > MAX_CHANGE_TABS) return [['prs', capital(w.change.many)]];

  const others = shown.filter((p) => p.number !== moving);
  return [
    ['pr', `${capital(w.change.one)} ${w.change.ref(moving)}`],
    ...others.map((p): [string, string] => [`pr:${p.number}`, `${capital(w.change.one)} ${w.change.ref(p.number)}`]),
  ];
}

// The commands that are a preview's: asked, moved to a new commit, taken down.
export const PREVIEW_COMMANDS = ['preview', 'preview-update', 'preview-stop'];
export const isPreviewRun = (run: { group?: string }) => run.group?.startsWith('preview:') ?? false;

// Whether the item's head has the preview's chip (#518, #1082): while its PR
// has a preview up or on its way, or had one in the last day (to see why it
// failed, or that it went).
export function hasPreview(item: Item, runs: ItemRun[], commands: ItemCommand[], now = Date.now()): boolean {
  if (item.preview) return true;
  const recent = (at: string | null | undefined) => Boolean(at) && now - Date.parse(at!) < DAY_MS;
  return (
    commands.some((c) => PREVIEW_COMMANDS.includes(c.kind) && (c.status === 'queued' || c.status === 'running' || recent(c.finishedAt ?? c.createdAt))) ||
    runs.some((run) => isPreviewRun(run) && (run.state === 'running' || recent(run.endedAt ?? run.startedAt)))
  );
}

// A spec of the workspace's specs git (#1141), talked over or approved: one stopped has nothing left.
export const isLocalSpec = (d: ItemDetail | undefined | null) => Boolean(d?.spec?.local && d.spec.outcome !== 'stopped');

// Whether Archivos is the spec's files: one in ronin without a pull request
// of its own here, before its parts or with two or more (#1231).
export const specOwnFiles = (item: Item, d: ItemDetail | undefined | null) => isLocalSpec(d) && (!d?.pr || (item.slices?.length ?? 0) > 1);

// The tab shown: the one chosen, while the page has it, or the first.
export function docOf(tabs: Array<[string, string]>, chosen: string | undefined): string | null {
  if (!tabs.length) return null;
  return tabs.some(([k]) => k === chosen) ? chosen! : tabs[0][0];
}

export type ItemAction = NonNullable<ItemDetail['actions']>[number];

// What the page's head offers on its PR (#1081): the item's list, the one
// the chat reads, with what it draws there (approving, asking for changes,
// merging, closing).
// A spec's own, at the head of its issue while it goes on (#1086, #1141):
// approving it. It asks, as the menu does, by a route of its own (`opens`);
// it decides no PR.
const specHead = (a: ItemAction) => a.opens === 'spec-approve';
// Closing it is in the chip of its state (#1198), and it's decided all the same.
export const headActions = (d: ItemDetail | null | undefined): ItemAction[] =>
  (d?.actions ?? []).filter((a) => (a.place === 'head' || a.id === 'close-pr') && !specHead(a));
export const specHeadActions = (d: ItemDetail | null | undefined): ItemAction[] => (d?.actions ?? []).filter((a) => a.place === 'head' && specHead(a));

// A draft, which the list doesn't decide: its page keeps the review panel
// (#111), on a PR's page and on its issue's. An exploration PR has its own
// approval (#93).
export const reviewsDraft = (item: Item, d: ItemDetail) =>
  (item.kind === 'pr' || item.kind === 'issue') && !d.exploration && d.pr?.state === 'OPEN' && d.pr.isDraft === true;

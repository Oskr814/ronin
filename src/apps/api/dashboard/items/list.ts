import { branchIdOf } from '@domains/model/stack.js';
import type { GithubState, OpenPr } from './types.js';
import type { PlannedWork } from '@platform/integrations/contract/planned.js';
import type { BlockRecord } from '@platform/state/local-state.js';
import type { WorkPause } from '@domains/model/types.js';
import { itemKey, workRunKey, type RunState, type RunSummary } from '@platform/agents/runs.js';
import type { IssueView } from './github.js';
import type { PreviewView, RepoGithub, UnassignedView, WorkSlice } from './types.js';

// The dashboard's sidebar (#65, #100): every open issue of each repo, put
// together from GitHub (the issues, ronin's slices, the open PRs and the
// issue each one belongs to) and from this runner's own runs. A PR lives
// inside its issue, and a run on it counts as the issue's. Listed without
// searching: ronin's issues, the ones it worked on in the last days and the
// exploration PR; the rest of the open issues are found by searching. A run
// on something that's no issue (a PR without one, a release's entry in Novedades) is an
// item too, shown only while it runs and in Hoy.

// 'open': an issue nobody is on.
export type ItemStatus = 'running' | 'blocked' | 'waiting' | 'open' | RunState;

export interface CheckView {
  name: string;
  outcome: 'passed' | 'pending' | 'failed';
  url?: string;
}

export interface SliceView {
  index: number;
  title: string;
  prNumber: number | null;
  status: 'merged' | 'open' | 'pending' | 'closed';
  // Its PR is open as a draft.
  draft?: boolean;
  checks?: 'passed' | 'pending' | 'failed' | 'none';
  reviewDecision?: OpenPr['reviewDecision'];
  // Planned with its detail (#1002): the slices it needs, counted from 0,
  // and its issue in the tracker, the page it opens.
  dependsOn?: number[];
  // The spec's requirements it covers (#1355).
  covers?: string[];
  issue?: { id: string; key: string; url: string };
  // Done, and kept by ronin to review it and publish it (#1220): 'review'
  // while it's still to be reviewed, 'publish' once it's ready to go out.
  staged?: 'review' | 'publish';
}

export interface PrView {
  number: number;
  title: string;
  url: string;
  author: string;
  isDraft: boolean;
  reviewDecision: OpenPr['reviewDecision'];
  checks: CheckView[];
}

export interface Item {
  id: string;
  repo: string;
  number?: number;
  // ronin's work's key in its tracker (owner/repo#552, ENG-12): what the
  // dashboard shows of it (#501, B5).
  key?: string;
  kind: 'issue' | 'pr' | 'other';
  title: string;
  url?: string;
  status: ItemStatus;
  // How it stands on GitHub, drawn with GitHub's icon (#129); unknown for an
  // old closed one, or what's no issue nor PR.
  github?: GithubState;
  // What it's waiting for, when no agent is on it.
  note?: string;
  lastRun?: RunSummary;
  runs: number;
  slices?: SliceView[];
  // The PR that's moving: a PR item's own, or an issue's lowest open slice PR.
  pr?: PrView;
  preview?: PreviewView;
  // A spec being talked over on the issue (#772): whether ronin is answering.
  spec?: { id: string; working: boolean };
  block?: BlockRecord;
  // A person paused it (#973): who, when and why.
  paused?: WorkPause;
  // Its issue has no assignee in the tracker, and why (#1371).
  unassigned?: UnassignedView;
  // Shown in the sidebar without searching.
  listed: boolean;
  // The exploration PR, fixed on top of its repo.
  pinned?: boolean;
  // Every open PR of the issue, to find it by a PR's number.
  prs?: number[];
  // Where its tracker plans it: its project and cycle (added by the snapshot, #101).
  linear?: PlannedWork;
}

function checksOf(pr: OpenPr): SliceView['checks'] {
  if (pr.checks.length === 0) return 'none';
  if (pr.checks.some((c) => c.outcome === 'failed')) return 'failed';
  if (pr.checks.some((c) => c.outcome === 'pending')) return 'pending';
  return 'passed';
}

function prView(pr: OpenPr): PrView {
  return { number: pr.number, title: pr.title, url: pr.url, author: pr.author, isDraft: pr.isDraft, reviewDecision: pr.reviewDecision, checks: pr.checks };
}

// What an open PR waits for, in the words of someone looking at it.
export function prNote(pr: OpenPr): string {
  const checks = checksOf(pr);
  if (pr.mergeable === 'CONFLICTING') return `conflictos en #${pr.number}`;
  if (checks === 'failed') return `checks fallando en #${pr.number}`;
  if (checks === 'pending') return `checks corriendo en #${pr.number}`;
  if (pr.reviewDecision === 'APPROVED') return `aprobado, falta el merge de #${pr.number}`;
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return `cambios pedidos en #${pr.number}`;
  if (pr.isDraft) return `#${pr.number} en borrador`;
  return `esperando review en #${pr.number}`;
}

function byKey(runs: RunSummary[]): Map<string, RunSummary[]> {
  const map = new Map<string, RunSummary[]>();
  for (const run of runs) {
    const key = itemKey(run);
    map.set(key, [...(map.get(key) ?? []), run]);
  }
  return map;
}

// The run keys that belong to an issue: its own, and those of its slices'
// PRs. A run on a slice PR alone (/resolve-conflicts, a preview's data) is
// keyed by the PR, but it's work on the issue: it shows there, not as an
// item of its own (#85).
export function issueRunKeys(
  repo: string,
  issue: { number: number; slices: Array<{ prNumber: number | null }> } | { id: string; workId?: string; slices: Array<{ prNumber: number | null }> },
): string[] {
  const own = 'id' in issue ? issue.id : `${repo}#${issue.number}`;
  // Its runs by its work, too: those of a work of another tracker have no issue number (B6b).
  const work = 'workId' in issue && issue.workId !== undefined ? [workRunKey(issue.workId)] : [];
  return [own, ...work, ...issue.slices.flatMap((s) => (s.prNumber !== null ? [`${repo}#${s.prNumber}`] : []))];
}

// The PRs of an issue, by the links the repo read made (linkPrs).
function linkedPrs(gh: RepoGithub, issue: number): number[] {
  return Object.entries(gh.prIssue)
    .filter(([, n]) => n === issue)
    .map(([pr]) => Number(pr));
}

// The run keys an item's history is made of: an open issue's (issueRunKeys
// plus its PRs') when GitHub lists it, otherwise just its own.
export function itemRunKeys(id: string, gh: RepoGithub | undefined): string[] {
  // A work of another tracker (`<workspace>/ENG-12`): its own, by its work (B6b), and its PRs'.
  const work = gh?.issues.find((i) => i.id === id && i.number === undefined);
  if (work) {
    const own = issueRunKeys(gh!.repo, { id, ...(work.workId ? { workId: work.workId } : {}), slices: work.slices });
    return [...new Set([...own, ...[...(work.prs ?? []), ...(work.past ?? [])].map((pr) => `${gh!.repo}#${pr}`)])];
  }
  const number = Number(/#(\d+)$/.exec(id)?.[1] ?? NaN);
  if (!gh || `${gh.repo}#${number}` !== id) return [id];
  const own = gh.issues.find((i) => i.number === number);
  if (!own && !gh.openIssues.some((i) => i.number === number)) return [id];
  return [
    ...new Set([
      ...issueRunKeys(gh.repo, { number, slices: own?.slices ?? [] }),
      ...[...linkedPrs(gh, number), ...(own?.past ?? [])].map((pr) => `${gh.repo}#${pr}`),
    ]),
  ];
}

// How people call it: #21 of its own repo, SAN-21 as it is.
const numberOf = (key: string) => key.replace(/^.*(#\d+)$/, '$1');

const newestFirst = (a: RunSummary, b: RunSummary) => b.startedAt.localeCompare(a.startedAt);

function runStatus(runs: RunSummary[]): RunState {
  return runs.some((run) => run.state === 'running') ? 'running' : runs[0].state;
}

// How a slice stands. Merged on the host before the model noted it (its tick
// comes later): merged, not closed. One the host's last read doesn't know,
// as a pull request just opened, stands as the model says (#1169).
function sliceStatus(slice: WorkSlice, gh: RepoGithub): SliceView['status'] {
  if (slice.checked) return 'merged';
  if (slice.prNumber === null) return 'pending';
  if (gh.prs.some((pr) => pr.number === slice.prNumber)) return 'open';

  const closed = gh.closed?.[slice.prNumber];
  if (closed) return closed === 'merged' ? 'merged' : 'closed';

  return slice.change?.state ?? 'closed';
}

// `runs`: newest first (listRuns). `github`: one per repo, or missing for a
// repo GitHub couldn't be read for — its runs still show.
export function buildItems(repos: string[], runs: RunSummary[], github: Array<RepoGithub | undefined>): Item[] {
  const runsByKey = byKey(runs);
  const items: Item[] = [];
  const seen = new Set<string>();

  for (const [i, repo] of repos.entries()) {
    const gh = github[i];
    if (!gh) continue;
    const prs = new Map(gh.prs.map((pr) => [pr.number, pr]));
    const previewFor = (numbers: number[]) => gh.previews.find((p) => numbers.includes(p.prNumber));

    // ronin's works (the model's, works.ts), then every other open issue.
    const managed = new Set(gh.issues.flatMap((work) => (work.number !== undefined ? [work.number] : [])));
    const issues = [
      ...gh.issues.map((work) => ({ own: work as IssueView | undefined, id: work.id, number: work.number, title: work.title, url: work.url })),
      ...gh.openIssues
        .filter((issue) => !managed.has(issue.number))
        .map((issue) => ({ own: undefined, id: `${repo}#${issue.number}`, number: issue.number as number | undefined, title: issue.title, url: issue.url })),
    ];
    for (const issue of issues) {
      const { own, id } = issue;
      const tracked = own !== undefined && own.status !== 'other';
      // Its PRs: by GitHub's links (an issue there), and the work's outside its slices (its spec's).
      const linked = [...new Set([...(issue.number !== undefined ? linkedPrs(gh, issue.number) : []), ...(own?.prs ?? [])])];
      const keys = [
        ...new Set([
          ...issueRunKeys(repo, { id, ...(own?.workId ? { workId: own.workId } : {}), slices: own?.slices ?? [] }),
          ...[...linked, ...(own?.past ?? [])].map((n) => `${repo}#${n}`),
        ]),
      ];
      for (const key of keys) seen.add(key);
      const itemRuns = keys.flatMap((key) => runsByKey.get(key) ?? []).sort(newestFirst);
      const slices: SliceView[] = (own?.slices ?? []).map((slice) => {
        const open = slice.prNumber !== null ? prs.get(slice.prNumber) : undefined;
        const status = sliceStatus(slice, gh);
        const draft = open ? open.isDraft : status === 'open' && slice.change?.draft;
        return {
          index: slice.index,
          title: slice.title,
          prNumber: slice.prNumber,
          status,
          ...(open ? { checks: checksOf(open), reviewDecision: open.reviewDecision } : {}),
          ...(draft ? { draft: true } : {}),
          ...(slice.dependsOn ? { dependsOn: slice.dependsOn } : {}),
          ...(slice.covers ? { covers: slice.covers } : {}),
          ...(slice.issue ? { issue: { id: slice.issue.id, key: slice.issue.key, url: slice.issue.url } } : {}),
          ...(slice.staged ? { staged: slice.staged } : {}),
        };
      });
      const moving = slices.find((s) => s.status === 'open');
      // A ronin issue's lowest open slice; otherwise (anyone else's issue, or
      // a ronin PR its slices don't list yet), its first open PR.
      const movingPr = moving?.prNumber != null ? prs.get(moving.prNumber) : linked.map((n) => prs.get(n)).find(Boolean);
      const running = itemRuns.some((run) => run.state === 'running');
      const blocked = own?.status === 'blocked';
      // Why, kept by its number, or another tracker's work by its key (ENG-12).
      const blockKey = issue.number ?? own?.key;
      const block = blocked ? ((blockKey !== undefined ? gh.blocks[blockKey] : undefined) ?? own?.block) : undefined;
      const nextSlice = slices.find((s) => s.status === 'pending');
      // Done and kept until ronin reviews and publishes it (#1220): still ronin's work going on.
      const staged = slices.some((s) => s.staged);
      const preview = previewFor([...slices.flatMap((s) => (s.prNumber !== null ? [s.prNumber] : [])), ...linked]);
      const specIssue = issue.number !== undefined ? String(issue.number) : own ? branchIdOf(own.key) : undefined;
      const spec = gh.specs?.find((s) => s.issue === specIssue);
      let note: string | undefined;
      if (spec) note = spec.working ? 'spec · respondiendo' : 'spec · borrador';
      else if (!running && !blocked && own?.paused) note = 'pausado';
      else if (!running && !blocked) {
        if (tracked) note = movingPr ? prNote(movingPr) : staged ? 'en curso' : nextSlice ? `por arrancar la parte ${nextSlice.index + 1}` : 'en curso';
        else if (movingPr) note = prNote(movingPr);
        else if (own?.waits) note = own.waits.length ? `espera a ${own.waits.map(numberOf).join(', ')}` : 'por ordenar';
      }
      items.push({
        id,
        repo,
        ...(issue.number !== undefined ? { number: issue.number } : {}),
        // A work's key in its tracker (#501, B5): owner/repo#552, ENG-12.
        ...(own ? { key: own.key } : {}),
        kind: 'issue',
        title: issue.title,
        url: issue.url,
        // Closed on GitHub before the model noted it: as GitHub says.
        github: (issue.number !== undefined ? gh.closed?.[issue.number] : undefined) ?? 'open',
        status: running || spec?.working ? 'running' : blocked ? 'blocked' : tracked || movingPr || spec ? 'waiting' : (itemRuns[0]?.state ?? 'open'),
        ...(note ? { note } : {}),
        ...(itemRuns[0] ? { lastRun: itemRuns[0] } : {}),
        runs: itemRuns.length,
        ...(slices.length ? { slices } : {}),
        ...(movingPr ? { pr: prView(movingPr) } : {}),
        ...(preview ? { preview } : {}),
        ...(spec ? { spec: { id: spec.id, working: spec.working } } : {}),
        ...(block ? { block } : {}),
        ...(own?.paused ? { paused: own.paused } : {}),
        ...(own?.unassigned ? { unassigned: own.unassigned } : {}),
        listed: own !== undefined || itemRuns.length > 0 || spec !== undefined,
        ...(linked.length ? { prs: linked } : {}),
      });
    }

    // ronin's rolling exploration PR, whether or not it ran lately.
    for (const pr of gh.prs) {
      if (!pr.headRefName.startsWith('ronin/exploration/')) continue;
      const id = `${repo}#${pr.number}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const itemRuns = runsByKey.get(id) ?? [];
      items.push({
        id,
        repo,
        number: pr.number,
        kind: 'pr',
        title: pr.title,
        url: pr.url,
        github: pr.isDraft ? 'draft' : 'open',
        status: itemRuns.length ? runStatus(itemRuns) : 'waiting',
        note: 'pull request de exploración abierto',
        ...(itemRuns[0] ? { lastRun: itemRuns[0] } : {}),
        runs: itemRuns.length,
        pr: prView(pr),
        listed: true,
        pinned: true,
      });
    }
  }

  // Everything else that ran lately: a human's PR it reviewed, an issue it
  // answered, a release's entry in Novedades, an issue that has since closed.
  for (const [id, itemRuns] of runsByKey) {
    if (seen.has(id)) continue;
    const last = itemRuns[0];
    const number = last.issueNumber ?? last.prNumber;
    const repoIndex = repos.indexOf(last.repo);
    const open = number !== undefined && repoIndex >= 0 ? github[repoIndex]?.prs.find((pr) => pr.number === number) : undefined;
    const preview = number !== undefined && repoIndex >= 0 ? github[repoIndex]?.previews.find((p) => p.prNumber === number) : undefined;
    const state: GithubState | undefined = open
      ? open.isDraft
        ? 'draft'
        : 'open'
      : number !== undefined && repoIndex >= 0
        ? github[repoIndex]?.closed?.[number]
        : undefined;
    // An issue GitHub's read doesn't have among the open ones has closed,
    // even when how it closed couldn't be read (its closed list failed).
    const gh = repoIndex >= 0 ? github[repoIndex] : undefined;
    const openIssue =
      last.issueNumber !== undefined ? (gh?.openIssues.find((i) => i.number === number) ?? gh?.issues.find((i) => i.number === number)) : undefined;
    const closedNow = last.issueNumber !== undefined && Boolean(gh?.fetchedAt) && !openIssue;
    items.push({
      id,
      repo: last.repo,
      ...(number !== undefined ? { number } : {}),
      kind: last.issueNumber !== undefined ? 'issue' : last.prNumber !== undefined ? 'pr' : 'other',
      title:
        open?.title ??
        openIssue?.title ??
        (number !== undefined ? gh?.closedTitles?.[number] : undefined) ??
        last.sliceTitle ??
        (last.issueNumber !== undefined ? `Issue #${last.issueNumber}` : last.prNumber !== undefined ? `Pull request #${last.prNumber}` : last.label),
      ...(open ? { url: open.url, pr: prView(open) } : {}),
      ...(state ? { github: state } : {}),
      status: runStatus(itemRuns),
      lastRun: last,
      runs: itemRuns.length,
      ...(preview ? { preview } : {}),
      // An issue ronin worked on lately is listed while it's still pending
      // work: not once GitHub says it closed (completed or not planned, or
      // just no longer among the open ones), which shows only while it's the
      // one open, or found by searching. One whose state is unknown (a repo
      // GitHub couldn't be read for yet) stays listed. A
      // PR without an issue or a release's entry in Novedades only shows while it runs and
      // in Hoy.
      listed: last.issueNumber !== undefined && state !== 'completed' && state !== 'not_planned' && !closedNow,
    });
  }

  // A fixed order, the newest issue or PR first: one doesn't jump to the top
  // of the sidebar because a run started on it (a preview's data, a
  // review) — its dot says it's running. What has no number (a release's
  // entry) goes last, the latest first.
  const activity = (item: Item) => item.lastRun?.endedAt ?? item.lastRun?.startedAt ?? '';
  return items.sort((a, b) => (b.number ?? -1) - (a.number ?? -1) || activity(b).localeCompare(activity(a)));
}

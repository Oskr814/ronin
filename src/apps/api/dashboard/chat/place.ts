import type { ItemPlace } from '@domains/chat/types.js';
import { workBranchOf } from '@domains/model/stack.js';
import type { IssueView, ItemRef, RepoGithub } from '../items/types.js';

// Which conversation an item opens (#1079): an issue and its PR share one,
// and an epic's is its spec's. A slice of a plan has its own, its
// sub-issue's, so an epic's doesn't mix several branches. An issue ronin
// does in one go has a single slice too, with no issue of its own: its PR
// is the issue's.

type Github = Pick<RepoGithub, 'issues' | 'prs' | 'prIssue' | 'closedBy'>;

const planned = (work: IssueView) => work.slices.length > 1;

// The item a PR's conversation is, or null when it's its own.
function issueOfPr(repo: string, pr: number, gh: Github): string | null {
  for (const work of gh.issues) {
    const slice = work.slices.find((s) => s.prNumber === pr);
    if (slice) return slice.issue?.id ?? (planned(work) ? null : work.id);
  }

  // A slice's PR just opened, not in its plan yet: not its epic's.
  const branch = gh.prs.find((p) => p.number === pr)?.headRefName;
  const work =
    gh.issues.find((w) => w.prs?.includes(pr) || w.past?.includes(pr)) ?? gh.issues.find((w) => w.number !== undefined && w.number === gh.prIssue[pr]);
  if (branch && workBranchOf(branch) !== null && work && planned(work)) return null;
  if (work) return work.id;

  const closed = Object.entries(gh.closedBy ?? {}).find(([, by]) => by === pr)?.[0];
  const issue = gh.prIssue[pr] ?? (closed !== undefined ? Number(closed) : undefined);

  return issue !== undefined ? `${repo}#${issue}` : null;
}

// Every PR the repo's read knows of.
function knownPrs(gh: Github): number[] {
  return [
    ...new Set([
      ...gh.prs.map((p) => p.number),
      ...gh.issues.flatMap((w) => [...w.slices.flatMap((s) => (s.prNumber !== null ? [s.prNumber] : [])), ...(w.prs ?? []), ...(w.past ?? [])]),
      ...Object.values(gh.closedBy ?? {}),
    ]),
  ];
}

export interface ChatPlace extends ItemPlace {
  // The open branch ronin may change from here; null while there's none.
  branch: string | null;
  // It's a PR whose branch is in a fork.
  fork?: true;
}

export function placeOf(repo: string, ref: ItemRef, gh: Github | undefined): ChatPlace {
  const item = ref.kind === 'work' ? ref.id : `${repo}#${ref.number}`;
  const prOf = (pr: number) => gh?.prs.find((p) => p.number === pr);
  // A fork's isn't in the repo: another branch of the same name may be.
  const branchOf = (pr: number) => {
    const open = prOf(pr);

    return open && !open.fork ? open.headRefName : null;
  };

  if (ref.kind === 'pr') {
    const issue = gh ? issueOfPr(repo, ref.number, gh) : null;

    return {
      item,
      kind: 'change',
      related: issue !== null ? [issue] : [],
      branch: branchOf(ref.number),
      ...(prOf(ref.number)?.fork ? { fork: true as const } : {}),
    };
  }

  const prs = gh ? knownPrs(gh).filter((pr) => issueOfPr(repo, pr, gh) === item) : [];
  // The one its page shows first, while it's this conversation's.
  const ordered = ref.pr !== undefined && prs.includes(ref.pr) ? [ref.pr, ...prs.filter((pr) => pr !== ref.pr)] : prs;

  return {
    item,
    kind: 'issue',
    related: ordered.map((pr) => `${repo}#${pr}`),
    branch: ordered.map(branchOf).find((b) => b !== null) ?? null,
  };
}

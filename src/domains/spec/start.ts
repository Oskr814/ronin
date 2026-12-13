import { config } from '@platform/config/config.js';
import type { OwnApproval } from '@platform/state/local-state.js';
import { activeCode, numberOfChange } from '@domains/model/repo-code.js';

// When a spec's pull request starts its work (docs/DESIGN.md §1), read
// through the repo's code integration (#970, stage 2).

export interface SpecPr {
  number: number;
  headRefName: string;
  isDraft: boolean;
}

// A spec's pull request as the host has it now: what tells whether it starts.
export interface SpecPrView extends SpecPr {
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  headRefOid: string;
  // A person approved it on the host.
  approved: boolean;
}

const STATES = { open: 'OPEN', merged: 'MERGED', closed: 'CLOSED' } as const;

// A spec ronin wrote (/spec): its branch is ronin/<issue>/spec, with a
// GitHub issue's number or a work's key of another tracker (eng-12, #501).
const SPEC_PR_BRANCH_RE = /^ronin\/[a-z0-9-]+\/spec$/;

// The ones of these numbers it can read, one read each, and none while
// nothing waits. One that can't be read is left for the next tick.
export async function readSpecPrs(numbers: number[]): Promise<SpecPrView[]> {
  if (numbers.length === 0) return [];

  const repo = await activeCode();
  const read = await Promise.all(numbers.map((n) => repo.code.getChange(repo.change(n)).catch(() => null)));

  return read.flatMap((change) =>
    change
      ? [
          {
            number: numberOfChange(change),
            state: STATES[change.state],
            isDraft: change.draft,
            headRefName: change.branch,
            headRefOid: change.headSha,
            approved: change.reviews.some((r) => r.state === 'approved'),
          },
        ]
      : [],
  );
}

// The go signal: a spec ronin wrote starts when a person approves it, draft
// or not (an older one may still be a draft); one a person wrote, when it's
// marked ready for review. Only open ones: whether it was taken already is
// the model's, and the caller's. `approvals`: the ones given in ronin
// (#658), which start a spec like an approval on the host.
export function specPrsToStart(read: SpecPrView[], approvals: Record<string, OwnApproval> = {}): SpecPr[] {
  const approved = (pr: SpecPrView) => pr.approved || (Boolean(pr.headRefOid) && approvals[pr.number]?.sha === pr.headRefOid);

  return read
    .filter((pr) => pr.state === 'OPEN')
    .filter((pr) => (SPEC_PR_BRANCH_RE.test(pr.headRefName) ? approved(pr) : !pr.isDraft))
    .map((pr) => ({ number: pr.number, headRefName: pr.headRefName, isDraft: pr.isDraft }));
}

// A spec ronin wrote that a person merged by hand, without approving it
// first (#772): its work starts all the same, once (the model says whether
// it did).
export function handMergedToStart(pr: Pick<SpecPrView, 'number' | 'state' | 'headRefName'>): SpecPr | null {
  return pr.state === 'MERGED' && SPEC_PR_BRANCH_RE.test(pr.headRefName) ? { number: pr.number, headRefName: pr.headRefName, isDraft: false } : null;
}

export async function handMergedSpecPr(number: number): Promise<SpecPr | null> {
  const [pr] = await readSpecPrs([number]);

  return pr ? handMergedToStart(pr) : null;
}

// Every .md file it has under config.specDir: a spec can pair a design
// with its plans, and all of them are context for slicing.
export async function specPathsOfPr(number: number): Promise<string[]> {
  const repo = await activeCode();
  const { files } = await repo.code.changeFiles(repo.change(number));
  const specFiles = files.map((f) => f.path).filter((path) => path.startsWith(`${config.specDir}/`) && path.endsWith('.md'));
  if (specFiles.length === 0) throw new Error(`el pull request #${number} no tiene un .md en ${config.specDir}: no se sabe cuál es el spec`);

  return specFiles;
}

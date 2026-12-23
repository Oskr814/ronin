import type { ChangeText } from '@platform/integrations/contract/code-content.js';
import { doneOf } from '@platform/integrations/contract/projects.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { GITHUB_KEY, refKey } from '../keys.js';
import { claimsOf, matcherOf, ownerOf, strong, whyOf, type Why } from './match.js';

// What an import would bring (#1292), before anything is saved: each issue
// with the pull requests found for it, for the person to confirm or correct.

export interface FoundPr {
  repo: string;
  number: number;
  title: string;
  url: string;
  branch: string;
  author: string | null;
  state: 'open' | 'draft' | 'merged' | 'closed';
  why: Why;
  // Linked unless the person takes it off.
  picked: boolean;
  // The other issues its branch or its closing line names.
  others: string[];
  // Of several issues, and nothing tells which: the person says it.
  unsure: boolean;
}

export interface PlannedIssue {
  // Its id in the tracker.
  id: string;
  key: string;
  title: string;
  url: string;
  state: string;
  open: boolean;
  done: boolean;
  // The model has it: it isn't made again, and it keeps its repo.
  inRonin: boolean;
  // Where its work goes; null when its repository is none of the workspace's.
  repo: string | null;
  prs: FoundPr[];
}

// What the model already has of an issue: its repo, and whether ronin has its own pull request in it.
export interface KnownWork {
  repo: string | null;
  own: boolean;
}

export interface PlanInput {
  works: ExternalWork[];
  // What each repo's pull requests say of themselves; empty, without looking for them.
  changes: Map<string, ChangeText[]>;
  // The workspace's repos the person may act on.
  repos: string[];
  // Where an issue goes when no pull request tells.
  repo: string;
  // By the issue's id in the tracker.
  known: Map<string, KnownWork>;
  // The pull requests the model has (`owner/repo#12`): each is already some issue's, or was taken off by hand.
  taken: ReadonlySet<string>;
}

export function planImport(input: PlanInput): PlannedIssue[] {
  const found = new Map<string, FoundPr[]>();
  for (const [repo, changes] of input.changes) {
    const matchers = input.works.map((w) => matcherOf(w.key, repo));
    for (const change of changes) {
      if (input.taken.has(refKey(repo, change.number))) continue;

      const claims = claimsOf(change, matchers);
      const owner = ownerOf(claims);
      for (const claim of claims) {
        const unsure = owner === 'several' && strong(claim);
        const picked = owner !== null && owner !== 'several' && owner.key === claim.key;
        const others = claims.filter((c) => c !== claim && strong(c)).map((c) => c.key);
        found.set(claim.key, [...(found.get(claim.key) ?? []), { repo, ...shownPr(change), why: whyOf(claim), picked, others, unsure }]);
      }
    }
  }

  return input.works.map((work) => {
    const known = input.known.get(work.ref.id);
    // ronin's own pull request is the issue's: no other is linked to it.
    const prs = known?.own ? [] : (found.get(work.key) ?? []);
    const repo = known ? known.repo : repoOf(work, prs, input);

    return {
      id: work.ref.id,
      key: work.key,
      title: work.title,
      url: work.url,
      state: work.stateName,
      open: work.status === 'open',
      done: doneOf(work),
      inRonin: Boolean(known),
      repo,
      // A work is of one repo: one of another isn't linked to it unless its repo changes.
      prs: prs.map((pr) => (pr.repo === repo ? pr : { ...pr, picked: false })),
    };
  });
}

const shownPr = (c: ChangeText) => ({
  number: c.number,
  title: c.title,
  url: c.url,
  branch: c.branch,
  author: c.author ? (c.author.login ?? c.author.id) : null,
  state: c.state === 'open' && c.draft ? ('draft' as const) : c.state,
});

// The one with most of its pull requests; a GitHub issue's, its own.
function repoOf(work: ExternalWork, prs: FoundPr[], { repos, repo }: PlanInput): string | null {
  const github = GITHUB_KEY.exec(work.key);
  if (github) return repos.find((r) => r.toLowerCase() === github[1]!.toLowerCase()) ?? null;

  const of = (r: string) => prs.filter((p) => p.repo === r && p.picked).length;
  const most = [...repos].sort((a, b) => of(b) - of(a))[0];

  return most && of(most) ? most : repo;
}

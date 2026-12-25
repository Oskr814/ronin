import type { AsksRead } from '@domains/review/asks/store.js';

// What ronin's review missed (#1341): the problems people found on its pull
// requests after the review, apart from the rest of what they asked.

const LISTED = 20;

export interface MissesView {
  // Whether it has been read of any pull request yet.
  started: boolean;
  prs: number;
  // Those with at least one problem.
  withMisses: number;
  // Problems reading the code would have shown, and ones that only show on the screen.
  code: number;
  screen: number;
  // Preferences, new ideas and questions.
  others: number;
  // The latest ones.
  list: Array<{ repo: string; pr: number; kind: 'code' | 'screen'; title: string }>;
}

export function computeMisses({ started, prs, asks }: AsksRead): MissesView {
  const problems = asks.flatMap(({ repo, pr, kind, title }) => (kind === 'code' || kind === 'screen' ? [{ repo, pr, kind, title }] : []));
  const code = problems.filter((p) => p.kind === 'code').length;

  return {
    started,
    prs,
    withMisses: new Set(problems.map((p) => `${p.repo}#${p.pr}`)).size,
    code,
    screen: problems.length - code,
    others: asks.filter((a) => a.kind === 'other').length,
    list: problems.slice(0, LISTED),
  };
}

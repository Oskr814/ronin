// A report of an error of ronin's own (its issue in ronin's repository).

// The issue's fields, by their id in .github/ISSUE_TEMPLATE/bug.yml, and
// what the agent found, which the form has no field for.
export interface IssueDraft {
  title: string;
  what: string;
  steps: string;
  // '' when nobody knows.
  cause: string;
  logs: string;
}

// What the agent proposes: what the person wrote stays as they wrote it.
export type Proposal = Pick<IssueDraft, 'title' | 'steps' | 'cause'>;

// Where the person was: the pages of the dashboard (pages.ts).
export type ReportPage = 'today' | 'item' | 'requests' | 'meetings' | 'deploys' | 'metrics' | 'explorations' | 'settings' | 'project';

export type Browser = 'Chrome' | 'Edge' | 'Firefox' | 'Safari' | 'Otro navegador';

export interface ReportPlace {
  page: ReportPage;
  browser: Browser;
}

export interface SimilarIssue {
  number: number;
  title: string;
  url: string;
  open: boolean;
  // When it was opened or, closed, when that was.
  at: string;
}

export interface ProposalRequest {
  text: string;
  page: ReportPage;
  // A change the person asks for in what's on the card.
  change: { draft: IssueDraft; ask: string } | null;
}

// Without one, the page asks the person what's missing.
export type ProposalState = { state: 'working' } | { state: 'done'; proposal: Proposal } | { state: 'none' };

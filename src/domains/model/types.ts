import type { Db } from '@platform/db/db.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { ScopeReading, TechnicalProposal } from '@platform/agents/scope.js';

// What the model's writes take and give (writes.ts).

export interface ModelWritesDeps {
  db: Db;
  repo: string;
  // What writes it: the tick, the dashboard.
  source: string;
  // Whether the tracker of a connection shows a work's tasks (its
  // capabilities.tasks); without it, none does.
  showsTasks?: (connectionId: string) => Promise<boolean>;
  // An installation of one person (#1371): what they delegate is the connection's account's.
  onePerson?: boolean;
  // The integrations of a connection, to open a work's change (B4).
  integrations?: {
    issues: (connectionId: string) => Promise<IssuesIntegration>;
    code: (connectionId: string) => Promise<CodeIntegration>;
  };
}

// Who asked for a work: by their username in ronin, or by their GitHub
// account when they did it there (approving a pull request).
export type Asker = { login: string } | { github: string };

// The change a run opens for a task: its branch, already pushed, and what
// it says. `closes`: whether merging it finishes the work (a direct issue's
// one task), or it's only one of its slices.
export interface OpenTaskChange {
  branch: string;
  base: string;
  title: string;
  body: string;
  draft: boolean;
  closes: boolean;
}

export interface SlicePr {
  number: number;
  url: string;
  branch: string;
  draft: boolean;
  headSha?: string | null;
  // Without them, the ones the model has stay (#1293).
  title?: string;
  author?: string | null;
}

// A slice as a plan leaves it (tasks.set): its title, and its detail when
// the plan gave one (#1002).
export type { PlannedSlice } from '@platform/actions/executors.js';

// A task as the tick reads it: by its slice's index (0-based), merged or
// not, and its PR. `detail` only when its plan gave one (#1002): what it
// covers and the positions (from 1) of the slices it needs.
export interface ModelSlice {
  index: number;
  title: string;
  checked: boolean;
  prNumber: number | null;
  // Its pull request was closed, and another part does it again (resume.ts).
  discarded?: true;
  detail?: { body: string; dependsOn: number[] };
}

export interface WorkRef {
  id: string;
  projectId: string | null;
  connectionId: string;
  // Its issue's id in the tracker (owner/repo#N, ENG-12).
  externalId: string;
}

// How a person closes a work from the dashboard (B5c).
export type ClosedAs = 'done' | 'discarded';

export interface ClaudeAccount {
  name: string;
  claudeConfigDir: string;
  // The repos that use it.
  repos?: string[];
}

// A work as the tick takes it (#501, B6a): its issue in its tracker (the
// ref and the key people call it by, ENG-12 or owner/repo#552), and the
// number of that issue when it's one of the repo's on GitHub (null on
// another tracker).
export interface TickWork {
  workId: string;
  number: number | null;
  ref: ExternalRef;
  key: string;
  title: string;
  url: string | null;
}

// The same works, with what the tick needs of each to work on it (#501,
// plan B, B2b): its issue (TickWork) and its url, its title and
// description, where it came from and its attempts. From the model, not
// from the labels.
export interface WorkingWork extends TickWork {
  connectionId: string;
  title: string;
  body: string | null;
  origin: string;
  options: Record<string, unknown>;
  attempts: number;
}

// A work, as the core names it (#501, B6a): the number of one of the
// active repo's issues on GitHub, or its issue in any tracker.
export type WorkTarget = number | ExternalRef;

// The state the tick moves a work to (ModelWrites.state): the names its
// state labels had on GitHub until #970.
export type TickState = 'ready' | 'in-progress' | 'blocked' | 'done';

// An issue the tick works on, from its work (#501, plan B, B2b). What it
// used to read from ronin's labels on GitHub is the work's (#970).
export interface TrackingIssue {
  // The number of the active repo's issue on GitHub; null for a work of
  // another tracker (#501, B6a), which `work` names.
  number: number | null;
  title: string;
  url: string;
  // A direct issue (fix-issue, its one slice) and not a spec's, whose
  // slices come from its plan: it didn't come from a spec and was never
  // planned. It was the ronin:issue-fix label.
  direct: boolean;
  // Its errors in a row (the work's attempts; it was ronin:attempts-N).
  attempts: number;
  // The work it is in the model, on any tracker: its issue's ref and the
  // key people call it by (ENG-12). Without it, the issue `number`.
  work?: { ref: ExternalRef; key: string };
  // Its work's id in the model, when the tick took it from there: what
  // its runs record (#501, B6b).
  workId?: string;
}

export interface Counts {
  created: number;
  updated: number;
  unchanged: number;
  removed: number;
}

export interface StuckWrite {
  operation: string;
  what: string;
  error: string | null;
}

export interface StuckWrites {
  // The issue's work or the PR's change, by its number; a work of another
  // tracker, by its key there (ENG-12).
  number?: number;
  key?: string;
  // Failed, or a day without going out.
  expired: boolean;
  writes: StuckWrite[];
}

// A work's branches are named after its key (#501, plan B, step B1): the
// part of `ronin/<id>/…` that says whose they are. On GitHub Issues the key
// is owner/repo#552 and the id its number, as always (`ronin/552/…`); on
// another tracker, its key in lowercase (ENG-12 → `ronin/eng-12/…`).
export type BranchId = number | string;

// A pull request as the tick and the work's flows decide on it: read from
// the code integration's change (statusOfChange in repo-code.ts, #970),
// with the shape the tick always had (GitHub's words for its states).
export interface PullRequestStatus {
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | '';
  checksPassing: boolean;
  // CI hasn't finished: not done running, as opposed to failed (checksPassing is false for both).
  checksPending: boolean;
  mergeable: boolean;
  headRefName: string;
  // The head commit: the internal review (#194) and auto-merge go by it.
  headRefOid: string;
  // The branch it merges into: a stack's bottom whose base never moved to the root shows here.
  baseRefName: string;
  isDraft: boolean;
  body: string;
  // What the model keeps of it to show (#1293).
  title?: string;
  author?: string | null;
}

export interface StackedPr extends PullRequestStatus {
  sliceIndex: number;
}

// The technical proposal a run of the work left before the code (#839):
// what it planned to touch, the scope the rules give it and the app most
// of its files fall in. What the autonomy of any work reads, as a portal
// request's.
export interface WorkTechnical {
  proposal: TechnicalProposal;
  estimate: ScopeReading;
  app: string | null;
  at: string;
  // The level whoever decided the work fixed for it, over its scope's: a
  // portal request's, decided by a dev (review) or by its autonomy (#838).
  // Kept in the work's options (`autonomy`), apart from the proposal.
  level?: 'review' | 'shadow' | 'tacit' | 'free';
}

// A person paused the work (#973): who, when and why. Kept in its options
// (`paused`); the tick starts nothing of it until someone resumes it.
export interface WorkPause {
  by: string | null;
  at: string;
  reason?: string;
}

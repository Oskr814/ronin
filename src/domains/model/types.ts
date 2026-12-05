import type { PullRequestStatus } from '@platform/github/github.js';
import type { Db } from '@platform/db/db.js';
import type { WorkState, TaskState, WorkOrigin, ChangeState } from '@platform/db/schema.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { LinearRef } from '@platform/linear/linear.js';
import type { ScopeReading, TechnicalProposal } from '@platform/agents/scope.js';

// What the model's writes take and give (writes.ts).

export interface ModelWritesDeps {
  db: Db;
  repo: string;
  // What writes it: the tick, the dashboard.
  source: string;
  // Runs the import of the repo, for a work the model doesn't have yet:
  // that issue's, which in personal mode is the only one it brings (#592).
  importRepo?: (repo: string, issue: number) => Promise<void>;
  // Whether the tracker of a connection shows a work's tasks (its
  // capabilities.tasks); without it, none does.
  showsTasks?: (connectionId: string) => Promise<boolean>;
  // The integrations of a connection, to open a work's change (B4).
  integrations?: {
    issues: (connectionId: string) => Promise<IssuesIntegration>;
    code: (connectionId: string) => Promise<CodeIntegration>;
  };
}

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
}

// A task as the tick reads it: by its slice's index (0-based), merged or
// not, and its PR.
export interface ModelSlice {
  index: number;
  title: string;
  checked: boolean;
  prNumber: number | null;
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

// `drift`: GitHub moved since the last pass (the model catches up, as
// expected while only the import writes it). `mismatch`: GitHub didn't move
// and the model says otherwise, or the model can't say what GitHub does
// (an unknown label, a slice's PR that doesn't exist).
export type DiffClass = 'drift' | 'mismatch';

export interface Diff {
  what: string;
  ref: string;
  class: DiffClass;
  expected?: unknown;
  found?: unknown;
  detail?: string;
  entityType?: 'work' | 'change';
  entityId?: string;
}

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

export interface GithubComment {
  author: string;
  body: string;
}

export interface GithubIssue {
  number: number;
  title: string;
  url: string;
  body: string;
  state: 'OPEN' | 'CLOSED';
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  labels: string[];
  assignees: string[];
  // The first ones: Linear's bot leaves its linkback right after the issue opens.
  comments: GithubComment[];
}

export interface GithubPr {
  number: number;
  title: string;
  url: string;
  body: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  headRefName: string;
  headRefOid: string | null;
  createdAt: string;
  updatedAt: string;
  labels: string[];
  // The last ones: where a spec PR says which issue its work went to.
  comments: GithubComment[];
}

export interface Snapshot {
  repo: string;
  issues: GithubIssue[];
  prs: GithubPr[];
}

export interface MappedTask {
  position: number;
  title: string;
  state: TaskState;
  prNumber: number | null;
}

export interface MappedBlock {
  reason: string;
  detail: string | null;
  unblock: Record<string, unknown>;
}

export interface MappedWork {
  number: number;
  key: string;
  url: string;
  title: string;
  // The issue's description, as it is (#501, B1).
  body: string;
  origin: WorkOrigin;
  // The portal request's number (legacy_portal_number) of a work that came from one.
  requestNumber: number | null;
  state: WorkState;
  responsible: string | null;
  options: Record<string, unknown>;
  attempts: number;
  runnerId: string | null;
  createdAt: string;
  closedAt: string | null;
  tasks: MappedTask[];
  blocks: MappedBlock[];
  linear: LinearRef | null;
  // The latest update on GitHub of the issue or any of its PRs: whether a
  // difference is GitHub having moved since the last pass.
  touchedAt: string;
}

export interface MappedChange {
  number: number;
  key: string;
  url: string;
  branch: string;
  state: ChangeState;
  headSha: string | null;
  autoMerge: boolean;
  draft: boolean;
  attempts: number;
  workNumber: number | null;
  blocks: MappedBlock[];
  createdAt: string;
  touchedAt: string;
}

// Something of today's state the model can't say as it is: noted as a
// difference on every pass until someone fixes it on GitHub.
export interface Anomaly {
  what: string;
  number: number;
  detail: string;
  touchedAt: string;
}

export interface MappedRepo {
  works: MappedWork[];
  changes: MappedChange[];
  anomalies: Anomaly[];
  // Logins of the people seen as assignees (never ronin's).
  people: string[];
}

export interface Counts {
  created: number;
  updated: number;
  unchanged: number;
  removed: number;
}

export interface ImportCursor {
  lastPassAt: string;
  // The first pass of the current run of passes without a mismatch; null
  // while the last one had any (or there was only the first pass).
  matchingSince: string | null;
  lastMismatchAt: string | null;
  lastDiffAt: string | null;
}

export interface ImportResult {
  repo: string;
  dryRun: boolean;
  firstPass: boolean;
  calls: number;
  counts: Record<string, Counts>;
  diffs: Diff[];
  cursor: ImportCursor;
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

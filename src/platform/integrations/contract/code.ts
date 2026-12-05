import type { ChangeState } from '@platform/db/schema.js';
import type { Connection, Cursor, ExternalRef, IdempotencyKey, IdentityRef, Page, QuotaView, WriteAttempt } from './common.js';
import type { ChangeActivityRead, ReleasesRead } from './activity.js';

// The code role (#501, §4): repos, branches, changes (PRs), checks, reviews
// and merge. GitHub; later, GitLab.

export interface CodeCapabilities {
  // The integration merges by itself once the change is ready: setAutoMerge exists.
  nativeAutoMerge: boolean;
  // Branch rules can require checks before merging.
  requiredChecks: boolean;
  webhooks: boolean;
}

// A repo in the code integration: owner/name in GitHub, a path in GitLab.
export interface ProjectRef {
  repo: string;
}

export interface Check {
  name: string;
  state: 'pending' | 'success' | 'failure' | 'skipped';
  url?: string;
}

export interface Review {
  author: IdentityRef;
  state: 'approved' | 'changes_requested' | 'commented';
  body: string;
  at: Date;
  // The commit it was left on: a request for changes on an older one was
  // already answered by a push, and waits for the person to look again.
  commitSha: string;
}

// What the integration decides from the reviews under the base's rules.
// null when the base has no rule about reviews.
export type ReviewDecision = 'approved' | 'changes_requested' | 'review_required';

export interface ExternalChange {
  ref: ExternalRef;
  project: ProjectRef;
  // What people call it: owner/repo#12, !12.
  key: string;
  title: string;
  body: string;
  branch: string;
  base: string;
  headSha: string;
  state: ChangeState;
  draft: boolean;
  // Those of the head commit: a push starts them over.
  checks: Check[];
  // The latest of each person.
  reviews: Review[];
  reviewDecision: ReviewDecision | null;
  // null while the integration is still working it out.
  mergeable: boolean | null;
  autoMerge: boolean;
  author: IdentityRef | null;
  url: string;
  updatedAt: Date;
}

export interface OpenChange {
  project: ProjectRef;
  // Already pushed. It's the change's natural key: opening again for a
  // branch with an open change returns that one and writes nothing.
  branch: string;
  base: string;
  title: string;
  body: string;
  draft?: boolean;
}

export interface ChangePatch {
  title?: string;
  body?: string;
  base?: string;
  draft?: boolean;
}

// A comment on a line of the change's diff.
export interface LineRef {
  path: string;
  line: number;
}

// A status of ronin's own on the head commit; it shows up among the checks.
// Setting the same name again replaces it.
export interface ChangeStatus {
  name: string;
  state: 'pending' | 'success' | 'failure';
  description?: string;
  url?: string;
}

export interface MergeOptions {
  // The head the person approved: if it moved, conflict instead of merging
  // something nobody saw.
  expectedHeadSha?: string;
}

export interface CodeIntegration extends Connection<CodeCapabilities> {
  changedSince(project: ProjectRef, cursor: Cursor | null): Promise<Page<ExternalChange>>;
  getChange(ref: ExternalRef): Promise<ExternalChange>;
  // Several at once, in the order asked, in as few reads as the API lets
  // (#548): what the planner reads of a work's open changes. One that isn't
  // there: not_found.
  getChanges(refs: ExternalRef[]): Promise<ExternalChange[]>;
  openChange(input: OpenChange): Promise<ExternalRef>;
  updateChange(ref: ExternalRef, patch: ChangePatch): Promise<void>;
  // The key is looked for before writing, unless it's the write's first try.
  comment(ref: ExternalRef, body: string, key: IdempotencyKey, line?: LineRef, attempt?: WriteAttempt): Promise<ExternalRef>;
  setStatus(ref: ExternalRef, status: ChangeStatus): Promise<void>;
  // The approval gate (§4): only as a person, with that person's
  // credential. As the integration's own distinct actor (ronin[bot],
  // ronin-agent): forbidden. Already merged: nothing.
  merge(ref: ExternalRef, as: IdentityRef, opts?: MergeOptions): Promise<void>;
  // Iff capabilities.nativeAutoMerge: the merge a person asked for, done by
  // the integration when the change is ready. null turns it off. Same rule
  // as merge for `as`.
  setAutoMerge?(ref: ExternalRef, as: IdentityRef | null): Promise<void>;
  // The API calls its credential has left (#508); null if it can't say.
  quota(): Promise<QuotaView | null>;
  // Whether the project runs CI at all. false: its changes never get
  // checks, and none is passing. Absent, or when it can't tell: true.
  runsCi?(project: ProjectRef): Promise<boolean>;
  // What its changes went through, and the releases it published, for
  // Métricas (#839, activity.ts).
  activity?: ChangeActivityRead;
  releases?: ReleasesRead;
}

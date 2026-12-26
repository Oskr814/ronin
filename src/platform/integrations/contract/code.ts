import type { ChangeState } from '@platform/db/schema.js';
import type { Connection, Cursor, ExternalRef, IdempotencyKey, IdentityRef, Page, QuotaView, WriteAttempt } from './common.js';
import type { ChangeActivityRead, ReleasesRead } from './activity.js';
import type { ChangeContent } from './code-content.js';
import type { ChangeConversation, PendingReviews, Reactions, ViewedFiles } from './code-review.js';
import type { CiJobs, ReleasePublishing } from './code-ci.js';

// The code role (#501, §4): repos, branches, changes (PRs), checks, reviews
// and merge. GitHub; later, GitLab. What the dashboard reads and writes of a
// change (#970) is in code-content.ts, code-review.ts and code-ci.ts.

export interface CodeCapabilities {
  // The integration merges by itself once the change is ready: setAutoMerge exists.
  nativeAutoMerge: boolean;
  // Branch rules can require checks before merging.
  requiredChecks: boolean;
  webhooks: boolean;
  // A person's review stays theirs until they send it: pendingReviews exists.
  pendingReview: boolean;
  // A person marks the files they already looked at: viewed exists.
  viewedFiles: boolean;
  // Comments take reactions: reactions exists, and comments say theirs.
  reactions: boolean;
  // The host runs the CI itself, with logs and re-runs: ci exists.
  ciJobs: boolean;
  // The host publishes releases of a tag: releasePublishing exists.
  publishReleases: boolean;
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
  // The number in its key, as changeRef takes it: 12.
  number: number;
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
  // Its branch is in another repo (a fork): ronin doesn't run its code.
  fromFork: boolean;
  url: string;
  createdAt: Date;
  updatedAt: Date;
  // How many files its diff changes (changeFiles lists them).
  changedFiles: number;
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
  // The commit it goes on: the head, without it. A status on a commit
  // that's no longer the head says nothing of the head's.
  commitSha?: string;
  // error: ronin itself failed to say (its review broke), not the code; it
  // shows among the checks as a failure.
  state: 'pending' | 'success' | 'failure' | 'error';
  description?: string;
  url?: string;
}

export interface MergeOptions {
  // The head the person approved: if it moved, conflict instead of merging
  // something nobody saw.
  expectedHeadSha?: string;
  // Merge even though the base's rules aren't met yet (an approval they ask
  // for on the host, when ronin's own approval stands in for it: #658), if
  // whoever merges may skip them. Without it, unmet rules: conflict.
  overrideRules?: boolean;
}

// A project the connection's credential reaches (#1438), to choose from.
export interface ReachableProject {
  repo: string;
  defaultBranch: string;
}

// A branch of the project (#1040), as Delegar a ronin offers it to start from.
export interface ProjectBranch {
  name: string;
  // When its last commit was made; null when the host doesn't say.
  committedAt: Date | null;
  // Its open change, if it has one.
  change: { number: number; title: string } | null;
}

// Which branches `listBranches` brings: those whose name has `query`, the
// latest commit first; at most `first` (default 100).
export interface BranchFilter {
  query?: string;
  first?: number;
  // In a single read, however many the project has: not every match, but
  // always the one named exactly `query`, and that one first.
  quick?: boolean;
}

export interface CodeIntegration extends Connection<CodeCapabilities>, ChangeContent, ChangeConversation {
  changedSince(project: ProjectRef, cursor: Cursor | null): Promise<Page<ExternalChange>>;
  getChange(ref: ExternalRef): Promise<ExternalChange>;
  // Several at once, in the order asked, in as few reads as the API lets
  // (#548): what the planner reads of a work's open changes. One that isn't
  // there: not_found.
  getChanges(refs: ExternalRef[]): Promise<ExternalChange[]>;
  // The ref of the change people call by that number in the project
  // (#12 in GitHub, !12 in GitLab), without reading it.
  changeRef(project: ProjectRef, number: number): ExternalRef;
  openChange(input: OpenChange): Promise<ExternalRef>;
  // With the connection's credential or, with `as`, with that person's own
  // (#1198): their edit, under the integration's rules.
  updateChange(ref: ExternalRef, patch: ChangePatch, as?: IdentityRef | null): Promise<void>;
  // The key is looked for before writing, unless it's the write's first try.
  comment(ref: ExternalRef, body: string, key: IdempotencyKey, line?: LineRef, attempt?: WriteAttempt): Promise<ExternalRef>;
  setStatus(ref: ExternalRef, status: ChangeStatus): Promise<void>;
  // As a person, with that person's credential; null, with the
  // connection's (#970): the merges ronin does once the approval gate let
  // it, like the auto-merge after the internal review. The gate itself is
  // the core's. A person's identity that is the connection's own distinct
  // actor (ronin[bot], ronin-agent): forbidden, it goes as null. Already
  // merged: nothing.
  merge(ref: ExternalRef, as: IdentityRef | null, opts?: MergeOptions): Promise<void>;
  // Iff capabilities.nativeAutoMerge: the merge a person asked for, done by
  // the integration when the change is ready. null turns it off. Same rule
  // as merge for `as`.
  setAutoMerge?(ref: ExternalRef, as: IdentityRef | null): Promise<void>;
  // The projects its credential reaches (#1438), the latest pushed first.
  listProjects?(): Promise<ReachableProject[]>;
  // The project's main branch (#1437), the one its changes go to unless told otherwise.
  defaultBranch?(project: ProjectRef): Promise<string>;
  // The project's branches (#1040), the latest commit first.
  listBranches?(project: ProjectRef, filter?: BranchFilter): Promise<ProjectBranch[]>;
  // Of these accounts, the ones a mention in the project doesn't reach
  // (#1198): they can't read it, or there's no such account. Where the
  // integration can tell.
  unreachable?(project: ProjectRef, logins: string[]): Promise<string[]>;
  // Asks these accounts to review an open change (#1146), as a person or,
  // with null, as the connection: all of them or none. Whom the integration
  // doesn't take (who opened it, who has no access): invalid; a closed one:
  // conflict. Returns everyone whose review it waits for now. Where it has it.
  requestReview?(ref: ExternalRef, logins: string[], as: IdentityRef | null): Promise<string[]>;
  // The API calls its credential has left (#508); null if it can't say.
  quota(): Promise<QuotaView | null>;
  // Whether the project runs CI at all. false: its changes never get
  // checks, and none is passing. Absent, or when it can't tell: true.
  runsCi?(project: ProjectRef): Promise<boolean>;
  // What its changes went through, and the releases it published, for
  // Métricas (#839, activity.ts).
  activity?: ChangeActivityRead;
  releases?: ReleasesRead;
  // What only some hosts have, each iff its capability (#970).
  pendingReviews?: PendingReviews;
  viewed?: ViewedFiles;
  reactions?: Reactions;
  ci?: CiJobs;
  releasePublishing?: ReleasePublishing;
}

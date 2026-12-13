import type { ChangeState } from '@platform/db/schema.js';
import type { ExternalRef, IdempotencyKey, IdentityRef } from '@platform/integrations/contract/common.js';
import type { CiRun, FailedCheck } from '@platform/integrations/contract/code-ci.js';
import type { LineRef, Review } from '@platform/integrations/contract/code.js';
import type { DiffSide, Reaction } from '@platform/integrations/contract/code-review.js';

// What the fake code host keeps (code.ts): its commits, changes, comments,
// threads and reviews, as plain records the parts in this folder share.

export interface StoredCommit {
  sha: string;
  parent: string | null;
  // path → text, the whole tree at this commit.
  tree: Map<string, string>;
  message: string;
  author: IdentityRef | null;
  at: Date;
}

export interface StoredComment {
  ref: ExternalRef;
  body: string;
  key: IdempotencyKey | null;
  // Where on the diff a line comment was left (its thread says the rest).
  line: LineRef | null;
  author: IdentityRef | null;
  createdAt: Date;
  // The thread it's in; null in the conversation.
  thread: string | null;
  // Whose pending review it's still in; null once sent.
  pendingOf: string | null;
  reactions: Reaction[];
}

export interface StoredThread {
  ref: ExternalRef;
  path: string;
  subject: 'line' | 'file';
  side: DiffSide;
  line: number | null;
  startLine: number | null;
  // The commit it was left on: once that line changed in the head, it's outdated.
  commitSha: string;
  resolved: boolean;
}

export interface StoredReview extends Review {
  ref: ExternalRef;
}

export interface StoredChange {
  id: string;
  number: number;
  repo: string;
  branch: string;
  base: string;
  title: string;
  body: string;
  state: ChangeState;
  draft: boolean;
  reviews: StoredReview[];
  mergeable: boolean | null;
  autoMergeBy: IdentityRef | null;
  mergedBy: IdentityRef | null;
  mergeCommitSha: string | null;
  // The base's head when it merged: what its diff was against.
  mergedBase: string | null;
  author: IdentityRef | null;
  fromFork: boolean;
  comments: StoredComment[];
  threads: StoredThread[];
  // person id → the pending review they have, on the commit it started on.
  pending: Map<string, { ref: ExternalRef; commitSha: string }>;
  // person id → path → the file's text when they marked it as viewed.
  viewed: Map<string, Map<string, string | null>>;
  createdAt: Date;
  updatedAt: Date;
  seq: number;
}

// The CI of the fake: a failed check's log, and the runs of a branch or tag.
export interface FakeCi {
  // sha → check name → its log.
  logs: Map<string, Map<string, Omit<FailedCheck, 'name'>>>;
  // repo → branch or tag → runs, the newest first.
  runs: Map<string, Map<string, CiRun[]>>;
}

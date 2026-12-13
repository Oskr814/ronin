import type { ExternalRef, IdempotencyKey, IdentityRef } from '@platform/integrations/contract/common.js';
import type { TaskView } from '@platform/integrations/contract/issues.js';

// How the fake tracker (issues.ts) keeps its works.

export interface StoredComment {
  ref: ExternalRef;
  body: string;
  key: IdempotencyKey | null;
  author: IdentityRef | null;
  at: Date;
}

export interface StoredWork {
  id: string;
  key: string;
  title: string;
  body: string;
  // The key ronin created it with, and the labels it was created with.
  createdWith: IdempotencyKey | null;
  labels: string[];
  // Who wrote it: a person in the tracker, the connection's account or the
  // person createAs wrote it as.
  createdBy: IdentityRef | null;
  // The project it was created for (what GitHub Issues would create it in).
  project: string | null;
  // With planning: the tracker's project and cycle it's in.
  planned: { projectId?: string; cycleId?: string };
  stateName: string;
  blocked: boolean;
  // A person asked for its slices stacked (GitHub's ronin:stack-prs); undefined: never said.
  stacked?: boolean;
  assignee: IdentityRef | null;
  comments: StoredComment[];
  // The tasks as the tracker shows them.
  tasks: TaskView[];
  // The key of the change that closed it (world.close).
  closedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  seq: number;
}

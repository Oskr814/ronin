import type { Db } from '@platform/db/db.js';
import type { WorkState } from '@platform/db/schema.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';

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

// A runner keeps a work while it's being worked: in progress or in review,
// without a block that stops it.
export const WORKING: WorkState[] = ['in_progress', 'in_review'];

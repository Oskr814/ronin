import type { Cursor, IdentityRef, Page } from './common.js';
import type { ProjectRef } from './code.js';

// What the works of a tracker and the changes of a code host went through,
// for Métricas (#839): when they opened and closed, who carried them, who
// was asked to review and when they did. Not what ronin does with them
// (that's the model's), but the team's work as a whole.
//
// A read from a cursor brings what changed after it, all of it in one
// page. Without one, the first read: what changed since `since`, and
// everything still open however old.

export interface WorkActivity {
  // What people call it: ENG-12, owner/repo#552.
  key: string;
  title: string;
  url: string;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  // How it closed; null while open. A duplicate counts as not planned.
  closedReason: 'completed' | 'not_planned' | null;
  assignees: IdentityRef[];
  labels: string[];
  // Each time it was opened again, where the tracker says.
  reopenedAt: Date[];
}

export interface ChangeActivity {
  // owner/repo#12, !12.
  key: string;
  title: string;
  url: string;
  author: IdentityRef | null;
  createdAt: Date;
  updatedAt: Date;
  mergedAt: Date | null;
  closedAt: Date | null;
  draft: boolean;
  // The last time it left draft: a review asked of a draft waits for this.
  readyAt: Date | null;
  // Only people: a team asked for review has no one to name.
  requests: Array<{ reviewer: IdentityRef; at: Date }>;
  // Every review sent, not only the latest of each person.
  reviews: Array<{ author: IdentityRef; state: string; at: Date }>;
  // The keys of the works it closes in this same code host (owner/repo#3).
  closes: string[];
}

export interface Release {
  tag: string;
  // Its title, as published; the tag when it has none.
  name: string;
  // Its page in the code host.
  url: string;
  publishedAt: Date;
  prerelease: boolean;
}

export interface ActivityRead {
  // How far back the first read goes.
  since: Date;
}

// What a role that tells its history has: optional in each contract.
export type WorkActivityRead = (cursor: Cursor | null, opts: ActivityRead & { project?: ProjectRef }) => Promise<Page<WorkActivity>>;
export type ChangeActivityRead = (project: ProjectRef, cursor: Cursor | null, opts: ActivityRead) => Promise<Page<ChangeActivity>>;
// The releases published since `since`, the newest first; with `first`,
// only that many.
export type ReleasesRead = (project: ProjectRef, since: Date, opts?: { first?: number }) => Promise<Release[]>;

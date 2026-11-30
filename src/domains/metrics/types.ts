// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export interface MIssue {
  number: number;
  title: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  // How it closed; null while open. A duplicate counts as not planned.
  reason: 'completed' | 'not_planned' | null;
  assignees: string[];
  labels: string[];
  reopenedAt: string[];
  // Each time ronin:blocked was put on it.
  blockedAt: string[];
}

export interface MPr {
  number: number;
  title: string;
  author: string;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  draft: boolean;
  // The last time it left draft: a review asked of a draft waits for this.
  readyAt: string | null;
  requests: Array<{ reviewer: string; at: string }>;
  reviews: Array<{ author: string; state: string; at: string }>;
  // Its fix attempts, by review or CI: the ronin:attempts-<n> labels it got
  // or, since #501's B2c, the attempts of its change in the model.
  attempts: number;
  closes: number[];
}

export interface MRelease {
  tag: string;
  publishedAt: string;
  prerelease: boolean;
}

export interface RepoData {
  repo: string;
  syncedAt: string;
  issues: Record<string, MIssue>;
  prs: Record<string, MPr>;
  releases: MRelease[];
}

export type Period = 7 | 30 | 90;

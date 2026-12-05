// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

// A work of the workspace's tracker (#839): a Linear issue, a GitHub one.
export interface MIssue {
  // How the dashboard opens it: owner/repo#12, or <workspace>/ENG-12.
  id: string;
  // What people call it: owner/repo#12, ENG-12.
  key: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  // How it closed; null while open. A duplicate counts as not planned.
  reason: 'completed' | 'not_planned' | null;
  // Who they are in ronin, where it knows them; if not, as the tracker names them.
  assignees: string[];
  labels: string[];
  reopenedAt: string[];
}

// A change of a repo of the workspace's code host: a pull request.
export interface MPr {
  id: string;
  key: string;
  repo: string;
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
  // Its fix attempts, as the model counts them (#501, B2c).
  attempts: number;
  // The keys of the works it closes.
  closes: string[];
}

export interface MRelease {
  repo: string;
  tag: string;
  publishedAt: string;
  prerelease: boolean;
}

// What Métricas has of the workspaces shown.
export interface TeamData {
  issues: MIssue[];
  prs: MPr[];
  releases: MRelease[];
}

export type Period = 7 | 30 | 90;

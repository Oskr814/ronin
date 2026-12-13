import type { Release } from '@platform/integrations/contract/activity.js';
import type { RequestRecord } from '@domains/model/requests/types.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

export interface PendingChange {
  // The commit on the branch: a squash-merged PR is one.
  sha: string;
  subject: string;
  pr: number | null;
  files: string[];
  // The apps of ronin.app.json it touches.
  apps: string[];
  // The portal requests whose PR it is.
  pedidos: number[];
}

export interface Pending {
  branch: string;
  head: string;
  // The last release of the same kind (a pre-release, or a full one). Null:
  // the repo has none yet, so there's nothing to compare with.
  base: { tag: string; sha: string } | null;
  // Oldest first, as they merged.
  changes: PendingChange[];
}

export type Problem =
  | { kind: 'tag-invalid' }
  | { kind: 'tag-exists' }
  | { kind: 'nothing' }
  | { kind: 'not-selective' }
  | { kind: 'no-base' }
  | { kind: 'unknown-pr'; pr: number }
  // A picked PR that doesn't apply onto the last release: the files that
  // clash, and the PRs not picked that changed them before it.
  | { kind: 'conflict'; pr: number | null; sha: string; files: string[]; needs: number[] };

export interface ReleaseRequest {
  tag: string;
  // The PRs to carry, or everything on the branch.
  prs: number[] | 'all';
  prerelease?: boolean;
}

export interface Plan {
  repo: string;
  tag: string;
  prerelease: boolean;
  mode: 'all' | 'pick';
  branch: string;
  base: Pending['base'];
  // The commit the tag goes on: the branch's head, or the cherry-picks'.
  // Null while there's a problem.
  target: string | null;
  changes: PendingChange[];
  apps: string[];
  notes: string;
  problems: Problem[];
  // What it was planned on: publishing refuses if that moved since.
  fingerprint: string;
}

// What the pending changes come from: the checkout, fetched, and the code host's
// releases and merged PRs, with the portal's requests as the model keeps them. Read all at once, and
// once for both kinds of release (and the dashboard's card of releases).
export interface RepoRead {
  releases: Release[];
  merged: Array<{ number: number; title: string; mergeCommit: string }>;
  requests: RequestRecord[];
}

export interface PublishRequest extends ReleaseRequest {
  title?: string;
  notes?: string;
  // Who asked for it (a GitHub login), for the record.
  by: string;
  // The plan's, as it was shown: refuses if what goes in changed since.
  fingerprint?: string;
}

export interface DeployRecord {
  repo: string;
  tag: string;
  prerelease: boolean;
  // Everything on the branch, or only the PRs someone picked (cherry-picked
  // onto the last release).
  mode: 'all' | 'pick';
  // The release it was compared with: what it adds is what came after.
  base: string | null;
  sha: string;
  url: string;
  changes: Array<{ pr: number | null; subject: string }>;
  pedidos: number[];
  // A GitHub login, or FOUND_BY: a release made on GitHub, outside ronin,
  // that the tick found (#462).
  by: string;
  at: string;
  // Its workflow runs: still going, all ended well, one failed, or none
  // showed up in time (the repo's workflow doesn't run on this tag).
  state: 'running' | 'deployed' | 'failed' | 'unknown';
  runs?: Array<{ name: string; conclusion: string; url: string }>;
  endedAt?: string;
  // The tag went up but the release couldn't be created.
  releaseError?: string;
  // When its people were told it's live (#462): set once, by whoever
  // followed it to the end first (the dashboard's follower or the tick).
  notifiedAt?: string;
}

export type { TagProblem } from '@platform/git/tag-pattern.js';

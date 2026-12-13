import type { ExternalRef, IdentityRef } from './common.js';
import type { Check, ProjectRef } from './code.js';

// What a code host runs and publishes, when it has its own CI and releases
// (#970): GitHub Actions and Releases; GitLab's pipelines and releases.
// Optional, each with its capability.

// A failed check of the change's head, with its job's log when the CI is
// the host's own (a status from outside it has none to read).
export interface FailedCheck {
  name: string;
  log: string;
  url?: string;
  // The CI failed it without running it because the account's minutes ran
  // out: nothing in the code to fix.
  outOfMinutes: boolean;
}

// A run of the CI on a branch or a tag (a deploy's workflow).
export interface CiRun {
  id: string;
  name: string;
  state: Check['state'];
  // What started it: push, release, workflow_dispatch…
  event: string;
  headSha: string;
  url: string;
}

// Iff capabilities.ciJobs.
export interface CiJobs {
  // The failed checks of the head, at most `first` (10), leaving out the
  // ones `skip` says (ronin's own statuses, which aren't about the code).
  failedChecks(ref: ExternalRef, opts?: { first?: number; skip?: (name: string) => boolean }): Promise<FailedCheck[]>;
  // Runs the head's failed jobs again, as the person: how many runs went again.
  rerunFailedChecks(ref: ExternalRef, as: IdentityRef): Promise<number>;
  // The latest runs of a branch or a tag, the newest first.
  runsOf(project: ProjectRef, refName: string): Promise<CiRun[]>;
}

export interface NewRelease {
  // Already pushed: a release of a tag that isn't there is invalid.
  tag: string;
  title: string;
  notes: string;
  prerelease: boolean;
}

// Iff capabilities.publishReleases: a release of a tag, once per tag
// (publishing it again returns the one there is). The published ones are
// read with `releases` (activity.ts).
export interface ReleasePublishing {
  publishRelease(project: ProjectRef, release: NewRelease): Promise<{ url: string }>;
}

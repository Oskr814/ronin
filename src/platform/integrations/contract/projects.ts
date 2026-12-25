import type { ProjectRef } from './code.js';
import type { ExternalRef } from './common.js';
import type { ExternalWork } from './issues.js';

// What groups issues in a tracker (#954): JIRA's epic, Linear's project,
// GitHub's milestone or a parent issue with sub-issues. ronin has one type
// for all of them, `project`, and each integration translates its own to it.
// Read only: ronin sees them, follows them and imports their issues (#1292).
// The ones it made itself, it also completes (#1352).

// What the tracker calls it, for its words (registry/vocabulary.ts).
export type ProjectKind = 'epic' | 'project' | 'milestone' | 'parent';

// A change the tracker shows on one of its issues (GitHub's closing pull
// requests, Linear's attachments): who opened it isn't always known.
export interface ProjectChange {
  url: string;
  number: number | null;
  state: 'open' | 'draft' | 'merged' | 'closed';
  author: string | null;
}

export interface ProjectChild {
  ref: ExternalRef;
  key: string;
  title: string;
  url: string;
  // The tracker's name for its state («En curso», «Done», «open»).
  stateName: string;
  open: boolean;
  // What the tracker gives as finished, whoever did it: JIRA's done (not a
  // canceled status), a Linear state of type completed, a GitHub issue
  // closed as completed. Canceled and «not planned» don't count.
  done: boolean;
  changes: ProjectChange[];
  // Who has it, as the tracker names them, and whether someone began it (a
  // state of its «in progress» kind; GitHub's issues don't say). Missing in
  // what was read before they were (#1146).
  assignee?: string | null;
  started?: boolean;
}

// An issue its tracker says is blocked by another: JIRA's «is blocked by»,
// Linear's «blocked by», GitHub's «blocked by». By their ids there.
export interface ProjectBlocker {
  work: string;
  needs: string;
}

export interface ExternalProject {
  // kind 'project'.
  ref: ExternalRef;
  kind: ProjectKind;
  // What people call it, when it has one: SAN-20, owner/repo#20. A Linear
  // project and a milestone have none: they're found by name or by link.
  key: string | null;
  title: string;
  body: string;
  stateName: string;
  open: boolean;
  url: string;
  children: ProjectChild[];
  // It has more children than those: they may be open.
  partial?: true;
  // ronin made it for a spec or its parts, and not a person: only then it's
  // ronin's to mark as completed (IssuesIntegration.completeProject).
  madeByRonin?: true;
}

export interface ProjectsRead {
  get(ref: ExternalRef): Promise<ExternalProject>;
  // The scope's (or `project`'s, a GitHub repo's) that the tracker finds for
  // `query`: by its key, its name, or its link pasted whole. Up to `first`.
  search(query: string, opts?: { first?: number; project?: ProjectRef }): Promise<ExternalProject[]>;
  // All of its issues whole, open and closed (#1292): what an import brings.
  // `get` gives only the first ones, without their description.
  works(ref: ExternalRef): Promise<ExternalWork[]>;
  // Which of its issues wait for another, whatever project that one is in
  // (#1146): asked for when they're delegated, not on every read.
  blockers(ref: ExternalRef): Promise<ProjectBlocker[]>;
  // The project one of its works is in: null when it's in none.
  of(work: ExternalRef): Promise<ExternalRef | null>;
}

// Finished as the tracker says it: closed as completed.
export const doneOf = (work: Pick<ExternalWork, 'status' | 'closedReason'>): boolean => work.status === 'closed' && work.closedReason === 'completed';

export function childOf(work: ExternalWork, { changes = [], started }: { changes?: ProjectChange[]; started?: boolean } = {}): ProjectChild {
  return {
    ref: work.ref,
    key: work.key,
    title: work.title,
    url: work.url,
    stateName: work.stateName,
    open: work.status === 'open',
    done: doneOf(work),
    changes,
    assignee: work.assignee?.login ?? null,
    ...(started === undefined ? {} : { started }),
  };
}

// A pull request's number, from its link: null for anything else.
export const pullNumberOf = (url: string): number | null => {
  const n = /\/pull\/(\d+)(?:[/?#]|$)/.exec(url)?.[1];
  return n ? Number(n) : null;
};

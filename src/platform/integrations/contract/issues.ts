import type { TaskState, WorkState } from '@platform/db/schema.js';
import type { ProjectRef } from './code.js';
import type { Connection, Cursor, ExternalRef, IdempotencyKey, IdentityRef, Page } from './common.js';

// The issues role (#501, §4): where the work lives. Linear, JIRA, GitHub
// Issues. ronin owns a work's state (§6) and the tracker reflects it.

// How the tracker shows a work's tasks (plan B's B3, #501): as sub-issues,
// as a checklist in its description (GitHub Issues), or not at all.
export type TasksShown = 'subtasks' | 'checklist' | 'none';

export interface IssuesCapabilities {
  // Unless 'none', reflectTasks exists.
  tasks: TasksShown;
  // States of its own (In Review, QA…) instead of just open and closed.
  customStates: boolean;
  // Moving a state goes through transitions that depend on the current one
  // (JIRA): reflectState can fail with no_transition.
  transitions: boolean;
  webhooks: boolean;
  // A structured field from which works are proposed (§12): proposals exists.
  proposals: boolean;
}

export interface ExternalWork {
  ref: ExternalRef;
  // What people call it: ENG-12, APP-482, owner/repo#552.
  key: string;
  title: string;
  body: string;
  status: 'open' | 'closed';
  // The tracker's own name for its state ('In Progress'; 'open' in GitHub).
  stateName: string;
  // Only when closed: done, or closed without doing it.
  closedReason: 'completed' | 'not_planned' | null;
  assignee: IdentityRef | null;
  // Whether it shows as blocked: what ronin reflected, or what a person put
  // or took off by hand.
  blocked: boolean;
  url: string;
  updatedAt: Date;
}

// A comment on a work, as the tracker shows it (#501, B5b: the dashboard's
// page of a work).
export interface WorkComment {
  ref: ExternalRef;
  // Who wrote it, as the tracker names them: a GitHub login, a Linear
  // name. null when it doesn't say (a deleted account).
  author: string | null;
  body: string;
  createdAt: Date;
}

// What the tracker shows of a work (§6): its state, and whether it's
// blocked (§3: an open block a person has to act on). How it shows the
// block is each integration's: GitHub with a label.
export interface WorkReflection {
  state: WorkState;
  blocked: boolean;
}

export interface TaskView {
  position: number;
  title: string;
  state: TaskState;
  // The key of its change in the code integration (owner/repo#N), if it has one.
  change: string | null;
}

// A work ronin creates in the tracker (#501, B7): a request from the
// portal, an exploration's finding, what a meeting asked for, a spec's.
export interface NewWork {
  title: string;
  body: string;
  // The project its code goes to. A tracker that covers several (GitHub
  // Issues: its repos) creates it in that one; one scope (a Linear team)
  // ignores it.
  project: ProjectRef;
  // By name, where the tracker has labels: made the first time one is needed.
  labels?: string[];
  assignee?: IdentityRef | null;
}

// An image ronin puts in a work's description (#501, B7d): a capture of
// the portal's, for the team.
export interface WorkImage {
  name: string;
  contentType: string;
  data: Uint8Array;
}

// A work someone proposed from the tracker, for the core to accept or not.
export interface Proposal {
  ref: ExternalRef;
  proposedBy: IdentityRef | null;
  at: Date;
}

export interface IssuesIntegration extends Connection<IssuesCapabilities> {
  get(ref: ExternalRef): Promise<ExternalWork>;
  // Creates it once per key: the key goes where the integration can keep it
  // (a hidden marker in the description) and is looked for before writing,
  // so creating it again returns the one there is.
  create(work: NewWork, key: IdempotencyKey): Promise<ExternalWork>;
  // Replaces its description, keeping the key it was created with. Already
  // like that: nothing.
  updateBody(ref: ExternalRef, body: string): Promise<void>;
  // Works of the connection's scope (a Linear team, a JQL) changed after the cursor.
  changedSince(cursor: Cursor | null): Promise<Page<ExternalWork>>;
  // Moves the tracker's state to the one mapped for `state` (configured per
  // connection), and shows the block or takes it off. Already like that:
  // nothing. No way to the state: no_transition.
  reflectState(ref: ExternalRef, reflection: WorkReflection): Promise<void>;
  // The work's comments, the oldest first: the last `last` (all of them
  // without it). ronin's own come too, with the key's marker as written.
  comments(ref: ExternalRef, opts?: { last?: number }): Promise<WorkComment[]>;
  // Returns the comment's ref. The key goes where the integration can keep
  // it (a hidden marker) and is looked for before writing.
  comment(ref: ExternalRef, body: string, key: IdempotencyKey): Promise<ExternalRef>;
  // null leaves it unassigned. Already like that: nothing.
  assign(ref: ExternalRef, who: IdentityRef | null): Promise<void>;
  // The line a change of `project` carries to tie it to the work (plan B's
  // B4, #501): closing it when the change merges, or only linking it. It's
  // how the tracker reads it: "Closes #12" in GitHub Issues, "Fixes ENG-12"
  // in Linear. One line, no line breaks.
  changeReference(ref: ExternalRef, opts: { closes: boolean; project: ProjectRef }): Promise<string>;
  // Unless capabilities.tasks is 'none': the tracker shows these tasks, all
  // of them (its sub-issues, its checklist), so repeating it writes nothing
  // new. A checklist shows what it can: each task's title, whether it's
  // merged and its change.
  reflectTasks?(ref: ExternalRef, tasks: TaskView[]): Promise<void>;
  // Iff capabilities.proposals.
  proposals?(cursor: Cursor | null): Promise<Page<Proposal>>;
  // The scope's open works (a Linear team's), the last changed first, up to
  // `first` (#501, B6d): what the dashboard offers to delegate. A tracker
  // whose issues the dashboard reads another way (GitHub's) doesn't have it.
  openWorks?(opts?: { first?: number }): Promise<ExternalWork[]>;
  // Shows the work's change in the tracker as a link to it (Linear's
  // attachment), when the tracker doesn't see it on its own as GitHub
  // Issues does. Linking the same change again writes nothing new.
  linkChange?(ref: ExternalRef, change: { url: string; title: string }): Promise<void>;
  // Keeps an image in the tracker (Linear's uploads) and returns the URL to
  // show it with in a description, as Markdown. A tracker whose images ronin
  // keeps elsewhere (GitHub Issues: the repo's evidence branch) doesn't
  // have it.
  uploadImage?(image: WorkImage): Promise<string>;
}

import type { TaskState, WorkState } from '@platform/db/schema.js';
import type { Connection, Cursor, ExternalRef, IdempotencyKey, IdentityRef, Page } from './common.js';

// The issues role (#501, §4): where the work lives. Linear, JIRA, GitHub
// Issues. ronin owns a work's state (§6) and the tracker reflects it.

export interface IssuesCapabilities {
  // Sub-issues: tasks are reflected as such, and reflectTasks exists.
  subtasks: boolean;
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
  url: string;
  updatedAt: Date;
}

export interface TaskView {
  position: number;
  title: string;
  state: TaskState;
}

// A work someone proposed from the tracker, for the core to accept or not.
export interface Proposal {
  ref: ExternalRef;
  proposedBy: IdentityRef | null;
  at: Date;
}

export interface IssuesIntegration extends Connection<IssuesCapabilities> {
  get(ref: ExternalRef): Promise<ExternalWork>;
  // Works of the connection's scope (a Linear team, a JQL) changed after the cursor.
  changedSince(cursor: Cursor | null): Promise<Page<ExternalWork>>;
  // Moves the tracker's state to the one mapped for `state` (configured per
  // connection). Already there: nothing. No way there: no_transition.
  reflectState(ref: ExternalRef, state: WorkState): Promise<void>;
  // Returns the comment's ref. The key goes where the integration can keep
  // it (a hidden marker) and is looked for before writing.
  comment(ref: ExternalRef, body: string, key: IdempotencyKey): Promise<ExternalRef>;
  // null leaves it unassigned. Already like that: nothing.
  assign(ref: ExternalRef, who: IdentityRef | null): Promise<void>;
  // Iff capabilities.subtasks: the sub-issues become these tasks, all of
  // them, so repeating it writes nothing new.
  reflectTasks?(ref: ExternalRef, tasks: TaskView[]): Promise<void>;
  // Iff capabilities.proposals.
  proposals?(cursor: Cursor | null): Promise<Page<Proposal>>;
}

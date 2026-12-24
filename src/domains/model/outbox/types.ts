import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { WorkReflection, TaskView, IssuesIntegration } from '@platform/integrations/contract/issues.js';
import type { OpenChange, ChangePatch, LineRef, ChangeStatus, CodeIntegration } from '@platform/integrations/contract/code.js';
import type { Notification, NotifyIntegration } from '@platform/integrations/contract/notify.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

// What a write made besides its own thing: the child works of a work's
// tasks (#1002), each one kept by its task so the dashboard opens it.
export interface MadeChildren {
  children: Array<{ task: string; ref: ExternalRef; key: string }>;
}

// What came of putting a work's responsible in the tracker (#1371), kept in
// the work's options (`assignment`):
// - asked: waiting to go out. placed: ronin put `who`.
// - kept: the issue had another assignee, who stays.
// - unknown: nobody knows who the responsible is in that tracker.
// - rejected: the tracker didn't take `who`.
export interface WorkAssignment {
  state: 'asked' | 'placed' | 'kept' | 'unknown' | 'rejected';
  who?: IdentityRef;
  // The assignee ronin put on the issue: the only one it may change.
  placed?: IdentityRef;
}

export interface AssignOutcome {
  state: 'placed' | 'kept' | 'unknown' | 'rejected' | 'released';
  placed: IdentityRef | null;
}

export interface OperationPayloads {
  'issues.comment': { ref: ExternalRef; body: string };
  'issues.reflectState': { ref: ExternalRef; reflection: WorkReflection };
  'issues.assign': { ref: ExternalRef; who: IdentityRef | null };
  // The work's responsible as its assignee (#1371), unless the issue has
  // another one ronin didn't put (assignment.ts). `who` null: nobody knows
  // who they are there. `part`: the issue of one of its parts. `ours` is
  // filled when it goes out: the assignee ronin put before.
  'issues.assignResponsible': { ref: ExternalRef; who: IdentityRef | null; part?: true; ours?: IdentityRef | null };
  // Takes off the assignee ronin put, if it's still there.
  'issues.releaseResponsible': { ref: ExternalRef; ours?: IdentityRef | null };
  // Unless capabilities.tasks is 'none'.
  'issues.reflectTasks': { ref: ExternalRef; tasks: TaskView[]; assignee?: IdentityRef };
  // The work's change as a link in the tracker (#501, B6d); nothing where it sees it on its own.
  'issues.linkChange': { ref: ExternalRef; url: string; title: string };
  // A pull request linked by hand and then unlinked (#945): its link out of the tracker.
  'issues.unlinkChange': { ref: ExternalRef; url: string };
  // A linked pull request merged (#945): the work one status forward in its workflow.
  'issues.advance': { ref: ExternalRef; pr: string };
  'code.openChange': OpenChange;
  'code.updateChange': { ref: ExternalRef; patch: ChangePatch };
  'code.comment': { ref: ExternalRef; body: string; line?: LineRef };
  'code.setStatus': { ref: ExternalRef; status: ChangeStatus };
  'notify.send': { to: IdentityRef; message: Notification };
}

export type OperationName = keyof OperationPayloads;

export interface Roles {
  issues: IssuesIntegration;
  code: CodeIntegration;
  notify: NotifyIntegration;
}

export type WriteRole = keyof Roles;

export type UnblockAction = 'retry' | 'discard';

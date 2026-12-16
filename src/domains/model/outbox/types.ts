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

export interface OperationPayloads {
  'issues.comment': { ref: ExternalRef; body: string };
  'issues.reflectState': { ref: ExternalRef; reflection: WorkReflection };
  'issues.assign': { ref: ExternalRef; who: IdentityRef | null };
  // Unless capabilities.tasks is 'none'.
  'issues.reflectTasks': { ref: ExternalRef; tasks: TaskView[] };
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

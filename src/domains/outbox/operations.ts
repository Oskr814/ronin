import type { ExternalRef, IdempotencyKey, IdentityRef, WriteAttempt } from '@platform/integrations/contract/common.js';
import { signature, withFooter } from '@platform/integrations/contract/signature.js';
import type { ChangePatch, ChangeStatus, CodeIntegration, LineRef, OpenChange } from '@platform/integrations/contract/code.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { log } from '@platform/logger.js';
import type { IssuesIntegration, TaskView, WorkReflection } from '@platform/integrations/contract/issues.js';
import type { Notification, NotifyIntegration } from '@platform/integrations/contract/notify.js';

// The writes the outbox sends (#501, §7), one entry per operation: the role
// whose contract it runs on, its payload, whether its text gets the visible
// signature (§5) and how it calls the integration. What the core enqueues
// is typed by this table, and the dispatcher runs nothing that isn't in it.
//
// merge and setAutoMerge are not here: they're a person's act from the
// dashboard, with that person's identity and right then (the approval gate,
// §4), not a write the core queues to go out later.

export interface OperationPayloads {
  'issues.comment': { ref: ExternalRef; body: string };
  'issues.reflectState': { ref: ExternalRef; reflection: WorkReflection };
  'issues.assign': { ref: ExternalRef; who: IdentityRef | null };
  // Unless capabilities.tasks is 'none'.
  'issues.reflectTasks': { ref: ExternalRef; tasks: TaskView[] };
  // The work's change as a link in the tracker (#501, B6d); nothing where it sees it on its own.
  'issues.linkChange': { ref: ExternalRef; url: string; title: string };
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

interface Operation<R extends WriteRole, P> {
  role: R;
  // The payload with the signature at the foot of its text, for an actor
  // that doesn't tell ronin apart from a person. Without it, the operation
  // writes nothing a person would read as theirs.
  sign?: (payload: P, footer: string) => P;
  run(integration: Roles[R], payload: P, key: IdempotencyKey, attempt?: WriteAttempt): Promise<ExternalRef | void>;
}

type OperationTable = { [O in OperationName]: Operation<OperationRole<O>, OperationPayloads[O]> };
type OperationRole<O extends OperationName> = O extends `${infer R}.${string}` ? (R extends WriteRole ? R : never) : never;

export const OPERATIONS: OperationTable = {
  'issues.comment': {
    role: 'issues',
    sign: (p, footer) => ({ ...p, body: withFooter(p.body, footer) }),
    run: (issues, p, key, attempt) => issues.comment(p.ref, p.body, key, attempt),
  },
  'issues.reflectState': {
    role: 'issues',
    run: (issues, p) => issues.reflectState(p.ref, p.reflection),
  },
  'issues.assign': {
    role: 'issues',
    run: (issues, p) => issues.assign(p.ref, p.who),
  },
  'issues.reflectTasks': {
    role: 'issues',
    run: (issues, p) => {
      if (!issues.reflectTasks) throw unsupported('issues.reflectTasks', 'tasks');

      return issues.reflectTasks(p.ref, p.tasks);
    },
  },
  // Only a link from the tracker's issue to its change: one that doesn't go
  // out is logged, never a block that stops the work. A transient failure
  // still waits its turn to go again.
  'issues.linkChange': {
    role: 'issues',
    run: async (issues, p) => {
      try {
        await issues.linkChange?.(p.ref, { url: p.url, title: p.title });
      } catch (error) {
        if (!(error instanceof IntegrationError) || error.retryable) throw error;
        log.error(`outbox: no se pudo enlazar ${p.url} en el issue del tracker; el trabajo sigue sin el enlace`, error);
      }
    },
  },
  'code.openChange': {
    role: 'code',
    sign: (p, footer) => ({ ...p, body: withFooter(p.body, footer) }),
    run: (code, p) => code.openChange(p),
  },
  'code.updateChange': {
    role: 'code',
    sign: (p, footer) => (p.patch.body === undefined ? p : { ...p, patch: { ...p.patch, body: withFooter(p.patch.body, footer) } }),
    run: (code, p) => code.updateChange(p.ref, p.patch),
  },
  'code.comment': {
    role: 'code',
    sign: (p, footer) => ({ ...p, body: withFooter(p.body, footer) }),
    run: (code, p, key, attempt) => code.comment(p.ref, p.body, key, p.line, attempt),
  },
  'code.setStatus': {
    role: 'code',
    run: (code, p) => code.setStatus(p.ref, p.status),
  },
  'notify.send': {
    role: 'notify',
    // Without quick actions, their links go in the text (§4): the notifier
    // would refuse the message as it is.
    run: (notify, p, key) => notify.send(p.to, notify.capabilities.actions ? p.message : actionsAsText(p.message), key),
  },
};

export function isOperation(name: string): name is OperationName {
  return Object.hasOwn(OPERATIONS, name);
}

// Where they live now, for whoever imports them from here.
export { signature, withFooter };

function actionsAsText(message: Notification): Notification {
  if (!message.actions?.length) return message;

  const links = message.actions.map((a) => `${a.label}: ${a.url}`).join('\n');

  return { subject: message.subject, text: `${message.text}\n\n${links}` };
}

function unsupported(operation: string, capability: string): IntegrationError {
  return new IntegrationError('unsupported', `${operation} pide la capacidad ${capability}, que esta conexión no tiene`);
}

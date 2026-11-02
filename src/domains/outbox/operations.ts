import type { WorkState } from '@platform/db/schema.js';
import type { ExternalRef, IdempotencyKey, IdentityRef } from '@platform/integrations/contract/common.js';
import type { ChangePatch, ChangeStatus, CodeIntegration, LineRef, OpenChange } from '@platform/integrations/contract/code.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { IssuesIntegration, TaskView } from '@platform/integrations/contract/issues.js';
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
  'issues.reflectState': { ref: ExternalRef; state: WorkState };
  'issues.assign': { ref: ExternalRef; who: IdentityRef | null };
  // Iff capabilities.subtasks.
  'issues.reflectTasks': { ref: ExternalRef; tasks: TaskView[] };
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
  run(integration: Roles[R], payload: P, key: IdempotencyKey): Promise<ExternalRef | void>;
}

type OperationTable = { [O in OperationName]: Operation<OperationRole<O>, OperationPayloads[O]> };
type OperationRole<O extends OperationName> = O extends `${infer R}.${string}` ? (R extends WriteRole ? R : never) : never;

export const OPERATIONS: OperationTable = {
  'issues.comment': {
    role: 'issues',
    sign: (p, footer) => ({ ...p, body: withFooter(p.body, footer) }),
    run: (issues, p, key) => issues.comment(p.ref, p.body, key),
  },
  'issues.reflectState': {
    role: 'issues',
    run: (issues, p) => issues.reflectState(p.ref, p.state),
  },
  'issues.assign': {
    role: 'issues',
    run: (issues, p) => issues.assign(p.ref, p.who),
  },
  'issues.reflectTasks': {
    role: 'issues',
    run: (issues, p) => {
      if (!issues.reflectTasks) throw unsupported('issues.reflectTasks', 'subtasks');

      return issues.reflectTasks(p.ref, p.tasks);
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
    run: (code, p, key) => code.comment(p.ref, p.body, key, p.line),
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

// The visible signature (§5): who asked for what ronin writes, as the
// person's account in that integration (@ana) or, without one linked, their
// name. Without a person behind it, just ronin.
export function signature(person: { login: string | null; name: string } | null): string {
  if (!person) return '🤖 ronin';

  return `🤖 ronin, a pedido de ${person.login ? `@${person.login}` : person.name}`;
}

const FOOTER_RULE = '\n\n---\n';

// The text with the footer under a rule; already signed with it, as it is.
export function withFooter(text: string, footer: string): string {
  if (text.endsWith(`${FOOTER_RULE}${footer}`)) return text;

  return `${text}${FOOTER_RULE}${footer}`;
}

function actionsAsText(message: Notification): Notification {
  if (!message.actions?.length) return message;

  const links = message.actions.map((a) => `${a.label}: ${a.url}`).join('\n');

  return { subject: message.subject, text: `${message.text}\n\n${links}` };
}

function unsupported(operation: string, capability: string): IntegrationError {
  return new IntegrationError('unsupported', `${operation} pide la capacidad ${capability}, que esta conexión no tiene`);
}

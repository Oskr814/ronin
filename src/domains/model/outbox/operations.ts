import type { ExternalRef, IdempotencyKey, WriteAttempt } from '@platform/integrations/contract/common.js';
import { signature, withFooter } from '@platform/integrations/contract/signature.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { log } from '@platform/logger.js';
import type { Notification } from '@platform/integrations/contract/notify.js';
import { placeResponsible, takeResponsibleOff } from './assignment.js';
import type { AssignOutcome, WriteRole, Roles, OperationName, OperationPayloads, MadeChildren } from './types.js';

// The writes the outbox sends (#501, §7), one entry per operation: the role
// whose contract it runs on, its payload, whether its text gets the visible
// signature (§5) and how it calls the integration. What the core enqueues
// is typed by this table, and the dispatcher runs nothing that isn't in it.
//
// merge and setAutoMerge are not here: they're a person's act from the
// dashboard, with that person's identity and right then (the approval gate,
// §4), not a write the core queues to go out later.

interface Operation<R extends WriteRole, P> {
  role: R;
  // The payload with the signature at the foot of its text, for an actor
  // that doesn't tell ronin apart from a person. Without it, the operation
  // writes nothing a person would read as theirs.
  sign?: (payload: P, footer: string) => P;
  run(integration: Roles[R], payload: P, key: IdempotencyKey, attempt?: WriteAttempt): Promise<ExternalRef | MadeChildren | { assigned: AssignOutcome } | void>;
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
  'issues.assignResponsible': {
    role: 'issues',
    run: async (issues, p) => {
      const assigned = await placeResponsible(issues, p);
      return p.part ? undefined : { assigned };
    },
  },
  'issues.releaseResponsible': {
    role: 'issues',
    run: async (issues, p) => ({ assigned: await takeResponsibleOff(issues, p) }),
  },
  'issues.reflectTasks': {
    role: 'issues',
    run: async (issues, p) => {
      if (!issues.reflectTasks) throw unsupported('issues.reflectTasks', 'tasks');

      const children = await issues.reflectTasks(p.ref, p.tasks, p.assignee ? { assignee: p.assignee } : undefined);
      return children?.length ? { children } : undefined;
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
  // As linkChange: a link left behind, or a status that didn't move, is
  // logged and never stops anything.
  'issues.unlinkChange': {
    role: 'issues',
    run: async (issues, p) => {
      try {
        await issues.unlinkChange?.(p.ref, p.url);
      } catch (error) {
        if (!(error instanceof IntegrationError) || error.retryable) throw error;
        log.error(`outbox: no se pudo quitar el enlace a ${p.url} del issue del tracker`, error);
      }
    },
  },
  'issues.advance': {
    role: 'issues',
    run: async (issues, p) => {
      try {
        const to = await issues.advance?.(p.ref);
        log.info(to ? `outbox: ${p.pr} se mergeó; el issue pasa a «${to}»` : `outbox: ${p.pr} se mergeó; el workflow del issue no tiene a dónde avanzar`);
      } catch (error) {
        if (!(error instanceof IntegrationError) || error.retryable) throw error;
        log.error(`outbox: ${p.pr} se mergeó, pero el issue no avanzó en su tracker`, error);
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

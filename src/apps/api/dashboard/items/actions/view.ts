import { config } from '@platform/config/config.js';
import { DomainError } from '@platform/errors.js';
import type { ActionView } from '../types.js';

// What an action is, as the item's page shows it, and the comment it writes.

export const MAX_TEXT = 4000;

// Closing not planned what someone asked for in the portal (#739): the
// reason is no longer optional. The person gets it, and it's what ronin
// learns from: a decline without one teaches nothing.
export const NOT_PLANNED = new Set(['close-issue', 'discard-work']);
export const REASON_FOR_REQUEST = 'Escribe el motivo: le llega a quien lo pidió en el portal.';

export function askReasonForRequest(actions: ActionView[]): ActionView[] {
  return actions.map((a) =>
    NOT_PLANNED.has(a.id)
      ? { ...a, text: { required: true, label: 'Por qué: le llega a quien lo pidió en el portal', placeholder: 'Por ejemplo: ya se resolvió en otro pedido' } }
      : a,
  );
}

// On a GitHub issue of a workspace on Linear or JIRA (#1294) nobody writes
// from here: it isn't delegated nor closed, and ending the work ronin has on
// it takes no comment. A portal request's reason still goes to the portal.
const WRITES_ON_ISSUE = new Set(['assign', 'close-issue']);
const COMMENTS_ON_ISSUE = new Set(['finish-work', 'discard-work']);

export function onReadOnlyIssue(actions: ActionView[]): ActionView[] {
  return actions
    .filter((a) => !WRITES_ON_ISSUE.has(a.id))
    .map((a) => {
      if (!COMMENTS_ON_ISSUE.has(a.id)) return a;
      const { text: _, ...rest } = a;

      return { ...rest, noComment: true as const };
    });
}

export const READ_ONLY_ISSUE = 'Ese issue es de GitHub y no del tracker de este workspace: desde aquí solo se puede leer.';

// The comment written as the person, which the page also shows before it's
// sent: the command after the mention, and what to prepare below it (the
// /preview parser reads the lines after the command too). The answer that
// unblocks an issue is just the answer, and so is the context that goes
// with an assignment: a mention there would also be read as a request. A
// /spike, /spec or /explore takes its app and instruction on one line, as
// "Nuevo issue" writes them.
export function actionComment(action: Pick<ActionView, 'id' | 'command'>, text?: string, app?: string): string {
  if (['unblock', 'assign', 'close-issue', 'finish-work', 'discard-work'].includes(action.id)) return text ?? '';
  if (['rerun-checks', 'retry-writes', 'discard-writes', 'pause-work', 'resume-work'].includes(action.id)) return '';
  // A preview keeps what to prepare below, on its own lines.
  if (app && action.id === 'preview') return `@${config.githubLogin} ${action.command} ${app}${text ? `\n\n${text}` : ''}`;
  if (app) return `@${config.githubLogin} ${action.command} ${app}${text ? ` ${text}` : ''}`;
  return `@${config.githubLogin} ${action.command}${text ? `\n\n${text}` : ''}`;
}

// A 409: the item isn't in a state for it.
export class ActionError extends DomainError {
  constructor(message: string) {
    super(message, { status: 409 });
  }
}

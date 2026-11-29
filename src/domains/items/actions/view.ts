import { config } from '@platform/config/config.js';
import { DomainError } from '@platform/errors.js';

// What an action is, as the item's page shows it, and the comment it writes.

export type ActionId =
  | 'resolve-conflicts'
  | 'preview'
  | 'preview-stop'
  | 'auto-merge-on'
  | 'auto-merge-off'
  | 'unblock'
  | 'assign'
  | 'spike'
  | 'spec'
  | 'prototype'
  | 'explore'
  | 'close-issue'
  | 'finish-work'
  | 'discard-work'
  | 'rerun-checks'
  | 'internal-review'
  | 'retry-writes'
  | 'discard-writes'
  | 'live-edit'
  | 'spec-stop'
  | 'spec-pr';

export interface ActionView {
  id: ActionId;
  label: string;
  // How it's written on GitHub, to recognize it.
  command: string;
  help: string;
  // The issue or PR it acts on and comments on: an issue's actions on its PR
  // go to the PR. None for what's done to a work of another tracker (B5c),
  // which has no number.
  target?: number;
  // Whether it takes words: what to prepare for a preview, the answer that unblocks an issue.
  text?: { required: boolean; label: string; placeholder: string };
  // The app it runs on, one of the repo's ronin.app.json: `{app}` in the preview stands for it.
  apps?: string[];
  // The repo it's done in, when there's a choice: an issue of another
  // tracker whose workspace has several (#699). The first, the item's.
  repos?: string[];
  // The one picked to start with, and why, next to it in the list: for a
  // preview, the one up now or the only app the PR changes.
  app?: string;
  appNote?: string;
  // The one that fits what the item is waiting for.
  primary?: boolean;
  // The comment that will be left, shown before it's sent; with text, `…` stands for it.
  preview: string;
  // Asked straight to ronin, without a comment on GitHub (#446).
  direct?: boolean;
  // Opens a page instead of asking ronin anything: a live edit session
  // (#752), which the dashboard opens itself (POST /api/live).
  // A spec's conversation (#772): asked for (POST /api/spec) or stopped.
  opens?: 'live' | 'spec' | 'spec-stop' | 'spec-pr';
}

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

// The comment written as the person, which the page also shows before it's
// sent: the command after the mention, and what to prepare below it (the
// /preview parser reads the lines after the command too). The answer that
// unblocks an issue is just the answer, and so is the context that goes
// with an assignment: a mention there would also be read as a request. A
// /spike, /spec or /explore takes its app and instruction on one line, as
// "Nuevo issue" writes them.
export function actionComment(action: Pick<ActionView, 'id' | 'command'>, text?: string, app?: string): string {
  if (['unblock', 'assign', 'close-issue', 'finish-work', 'discard-work'].includes(action.id)) return text ?? '';
  if (action.id === 'rerun-checks' || action.id === 'retry-writes' || action.id === 'discard-writes') return '';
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
